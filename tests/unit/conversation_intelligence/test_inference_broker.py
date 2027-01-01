"""Synthetic tests for the fixed, bounded inference subprocess boundary."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import os
import struct
import sys
from dataclasses import replace
from pathlib import Path
from typing import Any

import httpx
import pytest

from ac_platform.conversation_intelligence import gemini_audio
from ac_platform.conversation_intelligence.checkpoints import SourceBinding, canonical
from ac_platform.conversation_intelligence.entitlements import (
    ExecutionPermission,
    Quote,
    Reservation,
)
from ac_platform.conversation_intelligence.inference_broker import (
    BROKER_MODULE,
    BROKER_SCHEMA,
    CHILD_IDENTITY_MODULE,
    CHILD_TOKEN_FILE_ENV,
    BrokerLimits,
    InferenceBrokerError,
    InfisicalLauncher,
    ProcessInferenceBroker,
    _child_execute,
    _decode_frame,
    _decode_response,
    _encode_frame,
    _request_header,
    _run_subprocess,
)
from ac_platform.conversation_intelligence.provider_failure_observation import (
    PROVIDER_FAILURE_OBSERVATION_SCHEMA,
    ProviderFailureObservation,
)
from ac_platform.conversation_intelligence.providers import (
    BoundedProviders,
    ProviderError,
    ProviderResult,
)


def _reservation(payload: bytes, *, provider: str = "gemini") -> Reservation:
    digest = hashlib.sha256(payload).hexdigest()
    model = "gemini-2.5-flash" if provider == "gemini" else "openai/gpt-oss-120b"
    quote = Quote(
        "quote-1",
        SourceBinding("tenant-1", "recording-1", digest, "source-1"),
        "account-1",
        "scope-1",
        provider,
        model,
        "recipe-1",
        "extract_context_evidence",
        digest,
        "privacy-1",
        "permission-1",
        "terms-1",
        "retention-1",
        "professional-1",
        "pricing-zero",
        0,
        0,
        100,
        300,
    )
    return Reservation(
        "reservation-1",
        quote,
        ExecutionPermission("authority-1", quote.fingerprint, "owner", 300),
        "in_flight",
        "attempt-1",
    )


def _response(
    reservation: Reservation,
    payload: bytes,
    raw_json: bytes,
    **changes: Any,
) -> bytes:
    response_sha = hashlib.sha256(raw_json).hexdigest()
    header: dict[str, Any] = {
        "schema": BROKER_SCHEMA,
        "kind": "response",
        "status": "ok",
        "provider": reservation.quote.provider_id,
        "model": reservation.quote.provider_model,
        "request_id": "synthetic-request-1",
        "input_sha256": hashlib.sha256(payload).hexdigest(),
        "response_sha256": response_sha,
        "payload_len": len(raw_json),
        "usage": {"total_tokens": 3},
    }
    header.update(changes)
    return _encode_frame(header, raw_json)


def _failure_observation(
    reservation: Reservation,
    payload: bytes,
    **changes: Any,
) -> ProviderFailureObservation:
    values: dict[str, Any] = {
        "reservation_id": reservation.reservation_id,
        "attempt_id": reservation.attempt_id,
        "quote_fingerprint": reservation.quote.fingerprint,
        "provider": reservation.quote.provider_id,
        "model": reservation.quote.provider_model,
        "operation": reservation.quote.operation,
        "input_sha256": hashlib.sha256(payload).hexdigest(),
        "http_status": 500,
        "response_body_complete": True,
        "response_body_observed_bytes": 0,
        "response_body_sha256": hashlib.sha256(b"").hexdigest(),
        "provider_request_id_sha256": hashlib.sha256(b"request-123").hexdigest(),
        "retry_after_seconds": None,
        "diagnostic_category": None,
    }
    values.update(changes)
    return ProviderFailureObservation(**values)


class FakeRunner:
    def __init__(self, response_factory):
        self.response_factory = response_factory
        self.calls: list[tuple[tuple[str, ...], bytes, dict[str, str]]] = []
        self.timeouts: list[float] = []

    async def run(self, argv, request, *, environment, timeout_seconds, max_output_bytes):
        del max_output_bytes
        self.calls.append((tuple(argv), request, dict(environment)))
        self.timeouts.append(timeout_seconds)
        header, payload = _decode_frame(request, maximum_payload=32 * 1024 * 1024)
        return self.response_factory(header, payload)


@pytest.mark.parametrize("configured_timeout", [120, 800])
async def test_gemini_audio_keeps_parent_ceiling_and_passes_earlier_child_deadline(
    configured_timeout, monkeypatch
):
    audio = b"synthetic audio"
    reservation = _reservation(audio)
    quote = replace(
        reservation.quote,
        provider_model=gemini_audio.MODEL,
        recipe_revision=gemini_audio.RECIPE,
        operation=gemini_audio.OPERATION,
    )
    reservation = replace(
        reservation,
        quote=quote,
        permission=replace(reservation.permission, quote_fingerprint=quote.fingerprint),
    )
    monkeypatch.setattr(
        "ac_platform.conversation_intelligence.inference_broker.time.monotonic_ns",
        lambda: 50_000_000_000,
    )
    deadline = 50 + configured_timeout - 10
    observed = []

    class FakeProviders:
        def __init__(self, *, credentials, authorize):
            assert credentials == {"gemini": "synthetic-child-key"}
            self.authorize = authorize

        def transcribe(self, current, payload, *, broker_deadline, split_audio):
            self.authorize(current)
            assert current == reservation and payload == audio
            observed.append((broker_deadline, split_audio))
            return ProviderResult(
                "gemini",
                gemini_audio.MODEL,
                "synthetic-audio",
                hashlib.sha256(b"{}").hexdigest(),
                b"{}",
                {},
                {},
                reservation.quote.input_sha256,
            )

    def response(header, payload):
        assert header["split_audio"] is True
        assert header["audio_deadline_ns"] == deadline * 1_000_000_000
        with monkeypatch.context() as child_scope:
            child_scope.setattr(os, "environ", {"GEMINI_API_KEY": "synthetic-child-key"})
            child_scope.setattr(
                "ac_platform.conversation_intelligence.inference_broker.BoundedProviders",
                FakeProviders,
            )
            return _child_execute(_encode_frame(header, payload))

    runner = FakeRunner(response)
    await ProcessInferenceBroker(
        python_executable=sys.executable,
        limits=BrokerLimits(timeout_seconds=configured_timeout),
        runner=runner,
    ).execute(reservation, audio, split_audio=True)
    assert runner.timeouts == [configured_timeout]
    assert observed == [(deadline, True)]


def _listening(audio: bytes) -> Reservation:
    reservation = _reservation(audio)
    quote = replace(
        reservation.quote,
        provider_model=gemini_audio.MODEL + ":flex",
        recipe_revision=gemini_audio.RECIPE,
        operation=gemini_audio.OPERATION,
    )
    return replace(
        reservation,
        quote=quote,
        permission=replace(reservation.permission, quote_fingerprint=quote.fingerprint),
    )


def _flex_text(body: bytes) -> Reservation:
    reservation = _reservation(body)
    quote = replace(reservation.quote, provider_model="gemini-3.8-flash:flex")
    return replace(
        reservation,
        quote=quote,
        permission=replace(reservation.permission, quote_fingerprint=quote.fingerprint),
    )


@pytest.mark.parametrize("waits", [True, False])
async def test_the_child_hears_that_somebody_waits_only_when_somebody_does(
    waits, monkeypatch
) -> None:
    audio = b"synthetic audio"
    reservation = _listening(audio)
    heard: list[dict[str, Any]] = []

    class FakeProviders:
        def __init__(self, *, credentials, authorize):
            self.authorize = authorize

        def transcribe(self, current, payload, **options):
            self.authorize(current)
            heard.append(options)
            return ProviderResult(
                "gemini",
                gemini_audio.MODEL + ":flex",
                "synthetic-audio",
                hashlib.sha256(b"{}").hexdigest(),
                b"{}",
                {},
                {},
                current.quote.input_sha256,
            )

    def child(header, payload):
        # The frame of a call nobody waits for is the frame there always was.
        assert ("person_waits" in header) is waits
        with monkeypatch.context() as scope:
            scope.setattr(os, "environ", {"GEMINI_API_KEY": "synthetic-child-key"})
            scope.setattr(
                "ac_platform.conversation_intelligence.inference_broker.BoundedProviders",
                FakeProviders,
            )
            return _child_execute(_encode_frame(header, payload))

    broker = ProcessInferenceBroker(python_executable=sys.executable, runner=FakeRunner(child))
    await broker.execute(reservation, audio, **({"person_waits": True} if waits else {}))
    (options,) = heard
    assert options.pop("broker_deadline") > 0
    assert options == {"split_audio": False, **({"person_waits": True} if waits else {})}


@pytest.mark.parametrize("waits", [True, False])
async def test_the_child_writes_at_normal_speed_only_when_somebody_waits(
    waits, monkeypatch
) -> None:
    body = canonical({"input": "synthetic"})
    reservation = _flex_text(body)
    asked: list[dict[str, Any]] = []

    class FakeProviders:
        def __init__(self, *, credentials, authorize):
            self.authorize = authorize

        def generate(self, current, given, **options):
            self.authorize(current)
            assert canonical(given) == body
            asked.append(options)
            return ProviderResult(
                "gemini",
                "gemini-3.8-flash:flex",
                "synthetic-text",
                hashlib.sha256(b"{}").hexdigest(),
                b"{}",
                {},
                {},
                current.quote.input_sha256,
            )

    def child(header, payload):
        assert ("person_waits" in header) is waits
        assert "split_audio" not in header
        with monkeypatch.context() as scope:
            scope.setattr(os, "environ", {"GEMINI_API_KEY": "synthetic-child-key"})
            scope.setattr(
                "ac_platform.conversation_intelligence.inference_broker.BoundedProviders",
                FakeProviders,
            )
            return _child_execute(_encode_frame(header, payload))

    broker = ProcessInferenceBroker(python_executable=sys.executable, runner=FakeRunner(child))
    await broker.execute(reservation, body, **({"person_waits": True} if waits else {}))
    assert asked == [{"person_waits": True} if waits else {}]


async def test_a_waiting_person_is_said_only_where_there_is_a_queue_and_only_as_true() -> None:
    body = canonical({"input": "synthetic"})
    text = _reservation(body)
    runner = FakeRunner(lambda _header, payload: _response(text, payload, b"{}"))
    broker = ProcessInferenceBroker(python_executable=sys.executable, runner=runner)
    with pytest.raises(InferenceBrokerError, match="broker_request_invalid"):
        await broker.execute(text, body, person_waits=True)
    with pytest.raises(InferenceBrokerError, match="broker_request_invalid"):
        await broker.execute(_listening(b"audio"), b"audio", person_waits=1)  # type: ignore[arg-type]
    with pytest.raises(InferenceBrokerError, match="broker_request_invalid"):
        await broker.execute(_flex_text(body), body, split_audio=True)
    assert runner.calls == []
    header = _request_header(_listening(b"audio"), b"audio")
    timed = {**header, "audio_deadline_ns": 1, "split_audio": False}
    for wrong in ({**timed, "person_waits": False}, {**header, "person_waits": True}):
        answer, _ = _decode_frame(
            _child_execute(_encode_frame(wrong, b"audio")), maximum_payload=1024
        )
        assert (answer["status"], answer["error_code"]) == ("error", "broker_request_invalid")
    # A text request on a normal route has no queue; on a half-price one only True is said.
    for wrong in (
        {**_request_header(text, body), "person_waits": True},
        {**_request_header(_flex_text(body), body), "person_waits": False},
    ):
        answer, _ = _decode_frame(_child_execute(_encode_frame(wrong, body)), maximum_payload=1024)
        assert (answer["status"], answer["error_code"]) == ("error", "broker_request_invalid")


@pytest.mark.asyncio
async def test_execute_binds_route_and_deserializes_only_raw_response() -> None:
    body = canonical({"model": "synthetic", "input": "private source stays in the pipe"})
    reservation = _reservation(body)
    raw = b'{"answer":"synthetic"}'
    runner = FakeRunner(lambda _header, payload: _response(reservation, payload, raw))

    result = await ProcessInferenceBroker(
        python_executable=sys.executable,
        runner=runner,
    ).execute(reservation, body)

    assert result.provider == "gemini"
    assert result.model == "gemini-2.5-flash"
    assert result.input_sha256 == hashlib.sha256(body).hexdigest()
    assert result.raw_json == raw
    assert result.data == {"answer": "synthetic"}
    assert BROKER_MODULE in runner.calls[0][0]
    assert set(runner.calls[0][2]).isdisjoint(
        {"GEMINI_API_KEY", "GROQ_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY"}
    )


@pytest.mark.asyncio
async def test_execute_rejects_changed_input_before_child_launch() -> None:
    body = canonical({"input": "original"})
    reservation = _reservation(body)
    runner = FakeRunner(lambda _header, payload: _response(reservation, payload, b"{}"))

    with pytest.raises(InferenceBrokerError, match="broker_input_sha256_mismatch"):
        await ProcessInferenceBroker(python_executable=sys.executable, runner=runner).execute(
            reservation, canonical({"input": "changed"})
        )
    assert runner.calls == []


@pytest.mark.asyncio
async def test_launcher_passes_only_token_file_reference_to_sterile_child_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body, provider="groq")
    token_file = (Path.cwd() / "synthetic" / "groq-token").resolve()
    launcher = InfisicalLauncher(
        executable="infisical",
        provider_id="groq",
        project_ref="sales-xray-test",
        environment_ref="dev",
        secret_path_ref="/sales-xray-test/groq",  # noqa: S106 - synthetic path reference
        token_file_ref=token_file,
    )
    runner = FakeRunner(lambda _header, payload: _response(reservation, payload, b"{}"))
    monkeypatch.setenv("INFISICAL_TOKEN", "coordinator-token-must-not-reach-child")
    monkeypatch.setenv("GROQ_API_KEY", "provider-key-must-not-reach-parent-child")
    monkeypatch.setenv("AC_DATABASE_URL", "database-must-not-reach-parent-child")

    await ProcessInferenceBroker(
        python_executable=sys.executable,
        infisical=launcher,
        runner=runner,
    ).execute(reservation, body)

    argv, _, environment = runner.calls[0]
    assert argv[:4] == (sys.executable, "-m", CHILD_IDENTITY_MODULE, "--child")
    assert environment[CHILD_TOKEN_FILE_ENV] == str(token_file)
    assert "INFISICAL_TOKEN" not in environment
    assert "GROQ_API_KEY" not in environment
    assert "AC_DATABASE_URL" not in environment


@pytest.mark.asyncio
async def test_execute_caps_input_without_echoing_source() -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    runner = FakeRunner(lambda _header, payload: _response(reservation, payload, b"{}"))
    broker = ProcessInferenceBroker(
        python_executable=sys.executable,
        limits=BrokerLimits(max_input_bytes=len(body) - 1),
        runner=runner,
    )

    with pytest.raises(InferenceBrokerError, match="broker_input_too_large") as caught:
        await broker.execute(reservation, body)
    assert "synthetic" not in repr(caught.value)
    assert runner.calls == []


@pytest.mark.asyncio
async def test_response_route_digest_and_duplicate_data_are_untrusted() -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    raw = b'{"answer":"from raw"}'

    cases = [
        {"provider": "other"},
        {"response_sha256": "a" * 64},
        {"data": {"answer": "untrusted duplicate"}},
    ]
    for change in cases:
        runner = FakeRunner(
            lambda _header, payload, change=change: _response(reservation, payload, raw, **change)
        )
        with pytest.raises(InferenceBrokerError):
            await ProcessInferenceBroker(python_executable=sys.executable, runner=runner).execute(
                reservation, body
            )


@pytest.mark.asyncio
async def test_child_reads_only_the_exact_provider_credential_and_returns_raw_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    frame = _encode_frame(_request_header(reservation, body), body)
    observed: dict[str, Any] = {}
    raw = b'{"choices":[]}'

    class FakeProviders:
        def __init__(self, *, credentials, authorize):
            observed["credentials"] = credentials
            observed["authorize"] = authorize
            # Capture the adapter boundary itself: the provider adapter must
            # never observe Infisical identity or launcher metadata.
            observed["environment"] = dict(os.environ)

        def generate(self, current, request_body):
            observed["body"] = request_body
            return ProviderResult(
                "gemini",
                "gemini-2.5-flash",
                "child-request",
                hashlib.sha256(raw).hexdigest(),
                raw,
                {"choices": []},
                {"total_tokens": 1},
                hashlib.sha256(body).hexdigest(),
            )

    parent_environment_id = id(os.environ)
    parent_environment_names = frozenset(os.environ)
    # This entry point scrubs its disposable child environment. Invoking it in
    # pytest must never unset variables in the actual test-runner process.
    with monkeypatch.context() as child_scope:
        child_scope.setattr(
            os,
            "environ",
            {
                "GEMINI_API_KEY": "synthetic-child-key",
                "GROQ_API_KEY": "must-not-be-read",
                "ELEVENLABS_API_KEY": "must-not-be-read",
                "AC_PARENT_SETTING_FIXTURE": "must-not-reach-adapter",
                "INFISICAL_TOKEN": "synthetic-service-token",
                CHILD_TOKEN_FILE_ENV: "synthetic-token-file-reference",
                "INFISICAL_API_URL": "https://app.infisical.com",
                "INFISICAL_DISABLE_UPDATE_CHECK": "true",
                "AC_INFISICAL_PROJECT_ID": "synthetic-launcher-project",
            },
        )
        child_scope.setattr(
            "ac_platform.conversation_intelligence.inference_broker.BoundedProviders", FakeProviders
        )
        output = _child_execute(frame)
        assert "GEMINI_API_KEY" not in os.environ
        assert "GROQ_API_KEY" not in os.environ
        assert "ELEVENLABS_API_KEY" not in os.environ
        assert "AC_PARENT_SETTING_FIXTURE" not in os.environ

    environment_restored = (
        id(os.environ) == parent_environment_id
        and frozenset(os.environ) == parent_environment_names
    )
    assert environment_restored, "Child fixture must preserve the test-runner environment."
    result = await ProcessInferenceBroker(
        python_executable=sys.executable,
        runner=FakeRunner(lambda _header, _payload: output),
    ).execute(reservation, body)
    assert result.raw_json == raw
    assert observed["credentials"] == {"gemini": "synthetic-child-key"}
    assert observed["body"] == {"input": "synthetic"}
    assert observed["environment"] == {}
    assert "must-not-be-read" not in repr(output)


@pytest.mark.parametrize("code", ["provider_http_400", "provider_http_429", "provider_http_503"])
def test_child_preserves_allowlisted_provider_http_error_code(
    monkeypatch: pytest.MonkeyPatch, code: str
) -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    frame = _encode_frame(_request_header(reservation, body), body)

    class FailingProviders:
        def __init__(self, *, credentials, authorize):
            del credentials, authorize

        def generate(self, current, request_body):
            del current, request_body
            raise ProviderError(code)

    with monkeypatch.context() as child_scope:
        child_scope.setattr(
            "ac_platform.conversation_intelligence.inference_broker.BoundedProviders",
            FailingProviders,
        )
        child_scope.setattr(os, "environ", {"GEMINI_API_KEY": "synthetic-child-key"})
        output = _child_execute(frame)

    header, payload = _decode_frame(output, maximum_payload=4 * 1024 * 1024)
    assert payload == b""
    assert header["status"] == "error"
    assert header["error_code"] == code


@pytest.mark.asyncio
async def test_sanitized_failure_observation_crosses_child_and_parent(
    monkeypatch: pytest.MonkeyPatch,
):
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    observation = replace(
        _failure_observation(
            reservation,
            body,
            provider_request_id_sha256=hashlib.sha256(b"sk_live_synthetic_secret").hexdigest(),
        ),
        response_body_complete=False,
        response_body_observed_bytes=16_384,
        response_body_sha256=None,
    )
    frame = _encode_frame(_request_header(reservation, body), body)

    class FailingProviders:
        def __init__(self, *, credentials, authorize):
            del credentials, authorize

        def generate(self, current, request_body):
            del current, request_body
            raise ProviderError("provider_http_500", failure_observation=observation)

    with monkeypatch.context() as child_scope:
        child_scope.setattr(
            "ac_platform.conversation_intelligence.inference_broker.BoundedProviders",
            FailingProviders,
        )
        child_scope.setattr(os, "environ", {"GEMINI_API_KEY": "synthetic-child-key"})
        child_output = _child_execute(frame)

    child_header, child_payload = _decode_frame(child_output, maximum_payload=4 * 1024 * 1024)
    assert child_payload == b""
    assert child_header["error_code"] == "provider_http_500"
    assert child_header["failure_observation"] == observation.as_dict()
    assert child_header["failure_observation"]["schema"] == (PROVIDER_FAILURE_OBSERVATION_SCHEMA)
    assert child_header["failure_observation"]["http_status"] == 500
    assert child_header["failure_observation"]["response_body_complete"] is False
    assert b"sk_live_synthetic_secret" not in child_output
    assert b"synthetic-child-key" not in child_output

    runner = FakeRunner(lambda _header, _payload: child_output)
    with pytest.raises(InferenceBrokerError, match="^provider_http_500$") as caught:
        await ProcessInferenceBroker(python_executable=sys.executable, runner=runner).execute(
            reservation, body
        )
    assert caught.value.failure_observation == observation


@pytest.mark.parametrize(
    ("outcome", "code"),
    [
        (429, "provider_http_429"),
        (400, "provider_http_400"),
        (httpx.ConnectError, "provider_connection_failed_before_send"),
        (httpx.RemoteProtocolError, "provider_transport_or_response_failed"),
    ],
)
async def test_gemini_part_transport_error_crosses_real_child_boundary(monkeypatch, outcome, code):
    audio = b"synthetic audio"
    reservation = _reservation(audio)
    quote = replace(
        reservation.quote,
        provider_model=gemini_audio.MODEL,
        recipe_revision=gemini_audio.RECIPE,
        operation=gemini_audio.OPERATION,
    )
    reservation = replace(
        reservation,
        quote=quote,
        permission=replace(reservation.permission, quote_fingerprint=quote.fingerprint),
    )
    monkeypatch.setattr(gemini_audio, "speech_mp3", lambda _, **kw: b"fake mp3")
    monkeypatch.setattr(gemini_audio, "speech_ms", lambda _: 20 * 60_000)
    monkeypatch.setattr(gemini_audio, "cut", lambda _, offset, length, **kw: str(offset).encode())
    provider_body = canonical(
        {
            "error": {
                "code": outcome if isinstance(outcome, int) else 503,
                "message": "synthetic-child-key private response",
                "details": [
                    {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "301s"}
                ],
            }
        }
    )

    def handle(request):
        body = json.loads(request.read())
        piece = body["contents"][0]["parts"][0]["inline_data"]["data"]
        if base64.b64decode(piece) != b"600000":
            return httpx.Response(200, json={})
        if isinstance(outcome, int):
            return httpx.Response(outcome, headers={"Retry-After": "300"}, content=provider_body)
        raise outcome("synthetic-child-key private transport error")

    def adapter(**kwargs):
        return BoundedProviders(transport=httpx.MockTransport(handle), clock=lambda: 200, **kwargs)

    def response(header, payload):
        with monkeypatch.context() as child_scope:
            child_scope.setattr(os, "environ", {"GEMINI_API_KEY": "synthetic-child-key"})
            child_scope.setattr(
                "ac_platform.conversation_intelligence.inference_broker.BoundedProviders", adapter
            )
            output = _child_execute(_encode_frame(header, payload))
        assert b"synthetic-child-key" not in output
        assert b"private response" not in output
        assert b"private transport error" not in output
        return output

    runner = FakeRunner(response)
    broker = ProcessInferenceBroker(python_executable=sys.executable, runner=runner)
    with pytest.raises(InferenceBrokerError, match=f"^{code}$") as caught:
        await broker.execute(reservation, audio)
    observation = caught.value.failure_observation
    if isinstance(outcome, int):
        assert observation is not None
        assert observation.http_status == outcome
        assert observation.response_body_sha256 == hashlib.sha256(provider_body).hexdigest()
        assert observation.input_sha256 == hashlib.sha256(audio).hexdigest()
        assert observation.retry_after_seconds == (301 if outcome == 429 else 300)
    else:
        assert observation is None


@pytest.mark.parametrize(
    ("field", "replacement"),
    [
        ("reservation_id", "reservation-other"),
        ("attempt_id", "attempt-other"),
        ("quote_fingerprint", "0" * 64),
        ("provider", "groq"),
        ("model", "openai/gpt-oss-120b"),
        ("operation", "transcribe_scribe_v2"),
        ("input_sha256", "1" * 64),
        ("http_status", 503),
    ],
)
def test_parent_rejects_mismatched_failure_observation_binding(
    field: str, replacement: Any
) -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    observation = replace(_failure_observation(reservation, body), **{field: replacement})
    frame = _encode_frame(
        {
            "schema": BROKER_SCHEMA,
            "kind": "response",
            "status": "error",
            "error_code": "provider_http_500",
            "payload_len": 0,
            "failure_observation": observation.as_dict(),
        },
        b"",
    )
    with pytest.raises(InferenceBrokerError, match="^broker_response_invalid$"):
        _decode_response(frame, reservation, body, maximum_payload=1024)


def test_parent_rejects_extra_or_invalid_failure_observation_fields() -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    observation = _failure_observation(reservation, body).as_dict()
    observation["private_provider_text"] = "must never be forwarded"
    frame = _encode_frame(
        {
            "schema": BROKER_SCHEMA,
            "kind": "response",
            "status": "error",
            "error_code": "provider_http_500",
            "payload_len": 0,
            "failure_observation": observation,
        },
        b"",
    )
    with pytest.raises(InferenceBrokerError, match="^broker_response_invalid$"):
        _decode_response(frame, reservation, body, maximum_payload=1024)

    observation = _failure_observation(reservation, body).as_dict()
    observation["http_status"] = True
    frame = _encode_frame(
        {
            "schema": BROKER_SCHEMA,
            "kind": "response",
            "status": "error",
            "error_code": "provider_http_500",
            "payload_len": 0,
            "failure_observation": observation,
        },
        b"",
    )
    with pytest.raises(InferenceBrokerError, match="^broker_response_invalid$"):
        _decode_response(frame, reservation, body, maximum_payload=1024)


def test_frame_rejects_duplicate_keys_before_header_validation() -> None:
    raw_header = (
        b'{"schema":"'
        + BROKER_SCHEMA.encode()
        + b'","schema":"'
        + BROKER_SCHEMA.encode()
        + b'","kind":"response","status":"error",'
        + b'"error_code":"provider_http_500","payload_len":0}'
    )
    frame = struct.pack(">I", len(raw_header)) + raw_header
    with pytest.raises(InferenceBrokerError, match="^broker_frame_invalid$"):
        _decode_frame(frame, maximum_payload=1024)


def test_old_error_frame_without_observation_remains_compatible() -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    frame = _encode_frame(
        {
            "schema": BROKER_SCHEMA,
            "kind": "response",
            "status": "error",
            "error_code": "provider_http_500",
            "payload_len": 0,
        },
        b"",
    )
    with pytest.raises(InferenceBrokerError, match="^provider_http_500$") as caught:
        _decode_response(frame, reservation, body, maximum_payload=1024)
    assert caught.value.failure_observation is None


def test_child_collapses_unallowlisted_provider_error_without_echoing_remote_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    frame = _encode_frame(_request_header(reservation, body), body)
    malicious = "provider_http_429 raw provider body bearer sk_live_child_secret"

    class FailingProviders:
        def __init__(self, *, credentials, authorize):
            del credentials, authorize

        def generate(self, current, request_body):
            del current, request_body
            raise ProviderError(malicious)

    with monkeypatch.context() as child_scope:
        child_scope.setattr(
            "ac_platform.conversation_intelligence.inference_broker.BoundedProviders",
            FailingProviders,
        )
        child_scope.setattr(os, "environ", {"GEMINI_API_KEY": "synthetic-child-key"})
        output = _child_execute(frame)

    header, payload = _decode_frame(output, maximum_payload=4 * 1024 * 1024)
    assert payload == b""
    assert header["status"] == "error"
    assert header["error_code"] == "provider_dispatch_failed"
    assert malicious.encode() not in output
    assert b"sk_live_child_secret" not in output


@pytest.mark.asyncio
async def test_runner_exception_is_stable_and_does_not_echo_secret() -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)

    async def failing(*args, **kwargs):
        del args, kwargs
        raise RuntimeError("provider secret synthetic-child-key")

    with pytest.raises(InferenceBrokerError, match="^broker_process_failed$") as caught:
        await ProcessInferenceBroker(python_executable=sys.executable, runner=failing).execute(
            reservation, body
        )
    assert "synthetic-child-key" not in repr(caught.value)


@pytest.mark.asyncio
async def test_real_subprocess_timeout_terminates_and_joins_child() -> None:
    with pytest.raises(InferenceBrokerError, match="^broker_timeout$"):
        await _run_subprocess(
            (sys.executable, "-c", "import time; time.sleep(10)"),
            b"synthetic",
            environment={"PYTHONUTF8": "1"},
            timeout_seconds=0.05,
            max_output_bytes=1024,
        )


@pytest.mark.asyncio
async def test_timeout_kills_wrapper_spawned_descendant(tmp_path) -> None:
    marker = tmp_path / "descendant-would-have-written"
    wrapper = (
        "import subprocess,sys\n"
        "child=subprocess.Popen([sys.executable,'-c',"
        "'import pathlib,sys,time; time.sleep(.5); "
        'pathlib.Path(sys.argv[1]).write_text("leaked")\',sys.argv[1]])\n'
        "child.wait()\n"
    )
    with pytest.raises(InferenceBrokerError, match="^broker_timeout$"):
        await _run_subprocess(
            (sys.executable, "-c", wrapper, str(marker)),
            b"start",
            environment={"PYTHONUTF8": "1"},
            timeout_seconds=0.05,
            max_output_bytes=1024,
        )
    await asyncio.sleep(0.7)
    assert not marker.exists()


@pytest.mark.asyncio
async def test_real_subprocess_cancellation_joins_child() -> None:
    task = asyncio.create_task(
        _run_subprocess(
            (sys.executable, "-c", "import time; time.sleep(10)"),
            b"synthetic",
            environment={"PYTHONUTF8": "1"},
            timeout_seconds=5.0,
            max_output_bytes=1024,
        )
    )
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert task.done()


@pytest.mark.asyncio
async def test_cancellation_kills_wrapper_spawned_descendant(tmp_path) -> None:
    marker = tmp_path / "cancelled-descendant-would-have-written"
    wrapper = (
        "import subprocess,sys\n"
        "sys.stdin.buffer.read()\n"
        "child=subprocess.Popen([sys.executable,'-c',"
        "'import pathlib,sys,time; time.sleep(.5); "
        'pathlib.Path(sys.argv[1]).write_text("leaked")\',sys.argv[1]])\n'
        "child.wait()\n"
    )
    task = asyncio.create_task(
        _run_subprocess(
            (sys.executable, "-c", wrapper, str(marker)),
            b"start",
            environment={"PYTHONUTF8": "1"},
            timeout_seconds=5.0,
            max_output_bytes=1024,
        )
    )
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await asyncio.sleep(0.7)
    assert not marker.exists()


@pytest.mark.asyncio
async def test_repeated_cancellation_waits_for_process_tree_join() -> None:
    task = asyncio.create_task(
        _run_subprocess(
            (
                sys.executable,
                "-c",
                "import signal,time; "
                "signal.signal(signal.SIGTERM, lambda *_: None); time.sleep(10)",
            ),
            b"start",
            environment={"PYTHONUTF8": "1"},
            timeout_seconds=5.0,
            max_output_bytes=1024,
        )
    )
    await asyncio.sleep(0.05)
    task.cancel()
    await asyncio.sleep(0)
    # The first cancellation starts a deliberately non-immediate cleanup;
    # this second one must not release the caller before the kill/join finishes.
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert task.done()


@pytest.mark.asyncio
async def test_input_write_is_inside_whole_execution_deadline() -> None:
    with pytest.raises(InferenceBrokerError, match="^broker_timeout$"):
        await _run_subprocess(
            (sys.executable, "-c", "import time; time.sleep(10)"),
            b"x" * 1_000_000,
            environment={"PYTHONUTF8": "1"},
            timeout_seconds=0.05,
            max_output_bytes=1024,
        )


def test_infisical_launcher_is_fixed_and_rejects_secret_like_references() -> None:
    token_file = (Path.cwd() / "synthetic" / "infisical-token").resolve()
    launcher = InfisicalLauncher(
        executable="infisical",
        provider_id="gemini",
        project_ref="sales-xray",
        environment_ref="test",
        secret_path_ref="/provider-runtime/gemini",  # noqa: S106 - synthetic reference, never a value
        token_file_ref=token_file,
    )
    argv = launcher.argv(sys.executable)
    assert argv[:4] == (sys.executable, "-m", CHILD_IDENTITY_MODULE, "--child")
    assert argv[4:] == (
        "--infisical-executable",
        "infisical",
        "--project-id",
        "sales-xray",
        "--environment",
        "test",
        "--path",
        "/provider-runtime/gemini",
    )
    assert str(token_file) not in argv
    assert launcher.child_environment() == {CHILD_TOKEN_FILE_ENV: str(token_file)}
    assert launcher.provider_argv(sys.executable)[-4:] == (
        sys.executable,
        "-m",
        BROKER_MODULE,
        "--child",
    )
    with pytest.raises(ValueError):
        InfisicalLauncher(
            "infisical",
            "gemini",
            "project?token=secret",
            "test",
            "/provider-runtime/gemini",
            token_file,
        )
    with pytest.raises(ValueError):
        InfisicalLauncher(
            "infisical", "gemini", "project", "test", "/provider-runtime/gemini", "sk-live-secret"
        )
    with pytest.raises(ValueError, match="service token file reference required"):
        InfisicalLauncher(
            "infisical", "gemini", "project", "test", "/provider-runtime/gemini"
        ).argv(sys.executable)


def test_frame_rejects_truncated_or_oversized_payload() -> None:
    with pytest.raises(InferenceBrokerError, match="^broker_frame_invalid$"):
        _decode_frame(b"\x00\x00", maximum_payload=100)
    frame = _encode_frame({"payload_len": 5}, b"12345")
    with pytest.raises(InferenceBrokerError, match="^broker_frame_invalid$"):
        _decode_frame(frame, maximum_payload=4)


def test_error_response_does_not_accept_credential_shaped_code() -> None:
    frame = _encode_frame(
        {
            "schema": BROKER_SCHEMA,
            "kind": "response",
            "status": "error",
            "error_code": "provider_sk_live_secret",
            "payload_len": 0,
        },
        b"",
    )
    body = canonical({"input": "synthetic"})
    with pytest.raises(InferenceBrokerError, match="^broker_child_failed$"):
        from ac_platform.conversation_intelligence.inference_broker import _decode_response

        _decode_response(frame, _reservation(body), body, maximum_payload=1024)


def test_stale_reservation_is_rejected_without_launch() -> None:
    body = canonical({"input": "synthetic"})
    reservation = _reservation(body)
    stale = replace(reservation, state="reserved", attempt_id=None)
    with pytest.raises(InferenceBrokerError, match="broker_reservation_not_in_flight"):
        _request_header(stale, body)
