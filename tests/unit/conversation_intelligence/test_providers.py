"""Transport boundaries are exercised with fake credentials and intercepted HTTPS."""

import hashlib
import json
from dataclasses import replace

import httpx
import pytest

from ac_platform.conversation_intelligence import inference_broker, providers
from ac_platform.conversation_intelligence.checkpoints import SourceBinding, canonical
from ac_platform.conversation_intelligence.entitlements import (
    ExecutionPermission,
    Quote,
    Reservation,
)
from ac_platform.conversation_intelligence.limits import MAX_AUDIO_BYTES
from ac_platform.conversation_intelligence.openai_tasks import prepare_openai_body
from ac_platform.conversation_intelligence.provider_failure_observation import (
    MAX_ERROR_RESPONSE_BODY_BYTES,
)
from ac_platform.conversation_intelligence.providers import (
    BoundedProviders,
    ProviderError,
    ProviderResult,
    deepgram_transcript,
    scribe_transcript,
)
from ac_platform.conversation_intelligence.report_overview import OVERVIEW_MARKER


def grant(
    data, *, provider="gemini", model="gemini-2.5-flash", operation="extract_context_evidence"
):
    digest = hashlib.sha256(data).hexdigest()
    q = Quote(
        "q",
        SourceBinding("tenant", "recording", digest, "1"),
        "owner",
        "scope",
        provider,
        model,
        "test-v1",
        operation,
        digest,
        "synthetic-only",
        "test-permission",
        "test-terms",
        "test-retention",
        "test-purpose",
        "test-free-quote",
        1,
        0,
        100,
        300,
    )
    return Reservation(
        "r",
        q,
        ExecutionPermission("test-authority", q.fingerprint, "owner", 300),
        "in_flight",
        "attempt",
    )


def body():
    return {
        "contents": [{"parts": [{"text": "Synthetic test"}]}],
        "generationConfig": {"maxOutputTokens": 8},
    }


def client(handler, authorize=lambda _: None):
    return BoundedProviders(
        credentials={
            "gemini": "fake-never-real",
            "openai": "fake-never-real",
            "elevenlabs": "fake-never-real",
            "deepgram": "fake-never-real",
        },
        authorize=authorize,
        clock=lambda: 200,
        transport=httpx.MockTransport(handler),
    )


def _record_response(seen, raw_response):
    def handler(request):
        seen.append(request)
        return httpx.Response(200, content=raw_response)

    return handler


def test_generation_fixed_endpoint_bound_output_and_usage():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json={"candidates": [], "usageMetadata": {"totalTokenCount": 9}})

    result = client(handler).generate(grant(canonical(body())), body())
    assert (
        str(seen[0].url)
        == "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    )
    assert len(seen) == 1 and result.usage == {"totalTokenCount": 9}
    assert "fake-never-real" not in repr(result)


def test_groq_generation_uses_the_fixed_endpoint_and_declared_model():
    request_body = {
        "model": "openai/gpt-oss-120b",
        "messages": [{"role": "user", "content": "Synthetic test"}],
        "max_completion_tokens": 16,
    }
    seen = []

    def handler(request):
        seen.append(request)
        assert request.headers["authorization"] == "Bearer fake-never-real"
        return httpx.Response(200, json={"choices": [], "usage": {"total_tokens": 4}})

    provider = BoundedProviders(
        credentials={"groq": "fake-never-real"},
        authorize=lambda _: None,
        clock=lambda: 200,
        transport=httpx.MockTransport(handler),
    )
    result = provider.generate(
        grant(canonical(request_body), provider="groq", model="openai/gpt-oss-120b"),
        request_body,
    )
    assert str(seen[0].url) == "https://api.groq.com/openai/v1/chat/completions"
    assert result.usage == {"total_tokens": 4}


def test_openai_responses_is_fixed_stateless_no_tools_and_usage_bound():
    request_body = prepare_openai_body(
        {
            "model": "gpt-6-luna",
            "max_completion_tokens": 256,
            "messages": [
                {"role": "system", "content": OVERVIEW_MARKER + " synthetic"},
                {"role": "user", "content": "Synthetic-only input"},
            ],
        },
        task="coaching",
        reasoning_effort="low",
    )
    seen = []

    def handler(request):
        seen.append(request)
        assert request.headers["authorization"] == "Bearer fake-never-real"
        assert json.loads(request.content)["store"] is False
        return httpx.Response(
            200,
            headers={"x-request-id": "req_synthetic"},
            json={
                "usage": {
                    "input_tokens": 100,
                    "input_tokens_details": {"cached_tokens": 20, "cache_write_tokens": 10},
                    "output_tokens": 30,
                    "output_tokens_details": {"reasoning_tokens": 5},
                    "total_tokens": 130,
                },
                "output": [],
            },
        )

    provider = BoundedProviders(
        credentials={"openai": "fake-never-real"},
        authorize=lambda _: None,
        clock=lambda: 200,
        transport=httpx.MockTransport(handler),
    )
    result = provider.generate(
        grant(canonical(request_body), provider="openai", model="gpt-6-luna"), request_body
    )
    assert len(seen) == 1
    assert str(seen[0].url) == "https://api.openai.com/v1/responses"
    assert result.usage == {
        "input_tokens": 100,
        "output_tokens": 30,
        "total_tokens": 130,
        "cached_tokens": 20,
        "cache_write_tokens": 10,
        "reasoning_tokens": 5,
    }


def test_openai_responses_preserves_raw_receipt_when_usage_is_unknown():
    request_body = prepare_openai_body(
        {
            "model": "gpt-6-luna",
            "max_completion_tokens": 256,
            "messages": [
                {"role": "system", "content": OVERVIEW_MARKER + " synthetic"},
                {"role": "user", "content": "Synthetic-only input"},
            ],
        },
        task="coaching",
    )

    invalid_usages = (
        None,
        {
            "input_tokens": 100,
            "input_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 0},
            "output_tokens": 30,
            "output_tokens_details": {"reasoning_tokens": 31},
            "total_tokens": 130,
        },
    )
    for usage in invalid_usages:
        seen = []
        raw_response = json.dumps({"usage": usage, "output": []}, separators=(",", ":")).encode(
            "utf-8"
        )

        provider = BoundedProviders(
            credentials={"openai": "fake-never-real"},
            authorize=lambda _: None,
            clock=lambda: 200,
            transport=httpx.MockTransport(_record_response(seen, raw_response)),
        )
        result = provider.generate(
            grant(canonical(request_body), provider="openai", model="gpt-6-luna"),
            request_body,
        )
        assert result.usage == {}
        assert result.data["usage"] == usage
        assert result.raw_json == raw_response
        assert len(seen) == 1


def test_result_and_failures_never_retain_provider_content_or_credentials():
    sensitive_value = "fake-never-real-super-secret"

    def handler(_):
        return httpx.Response(
            403,
            text=json.dumps(
                {
                    "error": {
                        "message": f"permission_denied for {sensitive_value}; api_key_invalid",
                        "private_prompt": "Synthetic caller content must stay private",
                    }
                }
            ),
        )

    with pytest.raises(ProviderError) as caught:
        client(handler).generate(grant(canonical(body())), body())
    assert str(caught.value) == "provider_http_403"
    assert sensitive_value not in repr(caught.value)
    assert caught.value.diagnostic == "key_invalid"
    assert caught.value.failure_observation is not None
    assert caught.value.failure_observation.http_status == 403
    assert caught.value.failure_observation.diagnostic_category == "key_invalid"
    assert sensitive_value not in repr(caught.value.failure_observation)

    def success(_):
        return httpx.Response(
            200,
            json={"private_prompt": sensitive_value, "candidates": []},
        )

    result = client(success).generate(grant(canonical(body())), body())
    assert sensitive_value not in repr(result)
    assert sensitive_value in result.data["private_prompt"]


@pytest.mark.parametrize("status", [302, 401, 403])
def test_no_redirect_or_retry_and_no_error_body_disclosure(status):
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(
            status,
            headers={"Location": "https://evil.invalid"},
            text="fake-never-real private-call",
        )

    with pytest.raises(ProviderError) as caught:
        client(handler).generate(grant(canonical(body())), body())
    assert len(seen) == 1
    assert str(caught.value) == f"provider_http_{status}"


def test_transport_exception_is_stable_and_not_retried():
    attempts = []

    def handler(_):
        attempts.append(True)
        raise httpx.ReadTimeout("provider payload contains fake-never-real")

    with pytest.raises(ProviderError) as caught:
        client(handler).generate(grant(canonical(body())), body())
    assert len(attempts) == 1
    assert str(caught.value) == "provider_transport_or_response_failed"
    assert "fake-never-real" not in repr(caught.value)


@pytest.mark.parametrize(
    ("message", "diagnostic"),
    [
        ("schema has too many states for serving", "structured_schema_complexity"),
        ("maximum nesting depth exceeded", "structured_schema_depth"),
        ("null is not supported in schema", "structured_schema_null"),
        ("invalid responseJsonSchema", "structured_schema_rejected"),
    ],
)
def test_schema_errors_classify_without_disclosing_provider_text(message, diagnostic):
    def handler(_):
        return httpx.Response(400, json={"error": message + " secret-private-call"})

    with pytest.raises(ProviderError) as caught:
        client(handler).generate(grant(canonical(body())), body())
    assert str(caught.value) == "provider_http_400"
    assert caught.value.diagnostic == diagnostic
    assert caught.value.failure_observation is not None
    assert caught.value.failure_observation.diagnostic_category == diagnostic
    assert "secret-private-call" not in repr(caught.value)


def test_changed_input_and_stale_grant_never_dispatch():
    def handler(_):
        pytest.fail("unauthorized network dispatch")

    g = grant(canonical(body()))
    with pytest.raises(ProviderError):
        client(handler).generate(g, {**body(), "contents": []})
    with pytest.raises(ProviderError):
        client(handler).generate(replace(g, state="reserved", attempt_id=None), body())


def test_non_object_generation_payload_fails_with_a_stable_provider_error():
    with pytest.raises(ProviderError):
        client(lambda _: pytest.fail("invalid payload dispatched")).generate(
            grant(canonical(body())), []
        )


def test_authority_is_checked_at_dispatch():
    def deny(_):
        raise ProviderError("revoked")

    with pytest.raises(ProviderError, match="revoked"):
        client(lambda _: pytest.fail("network called"), deny).generate(
            grant(canonical(body())), body()
        )


def test_authorization_uses_a_canonical_body_snapshot_before_send():
    request_body = body()
    original_text = request_body["contents"][0]["parts"][0]["text"]
    seen = []

    def mutate_after_admission(_):
        request_body["contents"][0]["parts"][0]["text"] = "mutated after grant"

    def handler(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"candidates": []})

    provider = BoundedProviders(
        credentials={"gemini": "fake-never-real"},
        authorize=mutate_after_admission,
        clock=lambda: 200,
        transport=httpx.MockTransport(handler),
    )
    provider.generate(grant(canonical(request_body)), request_body)
    assert seen[0]["contents"][0]["parts"][0]["text"] == original_text


def test_transport_timeout_is_finite_and_single_shot():
    seen = []

    def handler(request):
        seen.append(request.extensions["timeout"])
        return httpx.Response(200, json={"candidates": []})

    client(handler).generate(grant(canonical(body())), body())
    assert len(seen) == 1
    assert set(seen[0]) == {"connect", "read", "write", "pool"}
    assert all(type(value) is int and 0 < value <= 180 for value in seen[0].values())


def test_streaming_response_has_a_whole_execution_deadline():
    ticks = []

    def monotonic():
        ticks.append(True)
        return 0.0 if len(ticks) == 1 else 301.0

    class Chunked(httpx.SyncByteStream):
        def __iter__(self):
            yield b'{"candidates":'
            yield b"[]}"

    def handler(_):
        return httpx.Response(200, stream=Chunked())

    with pytest.raises(ProviderError):
        BoundedProviders(
            credentials={"gemini": "fake-never-real"},
            authorize=lambda _: None,
            clock=lambda: 200,
            monotonic=monotonic,
            transport=httpx.MockTransport(handler),
        ).generate(grant(canonical(body())), body())
    assert ticks


@pytest.mark.parametrize("reservation_id", ["r", "01234567-89ab-4cde-8f01-23456789abcd"])
def test_http_failure_observation_binds_attempt_and_complete_bounded_body(reservation_id):
    source = replace(grant(canonical(body())), reservation_id=reservation_id)
    response_body = b'{"error":"synthetic schema rejection"}'

    def handler(_):
        return httpx.Response(
            500,
            headers={"x-request-id": "request-123", "retry-after": "45"},
            content=response_body,
        )

    with pytest.raises(ProviderError) as caught:
        client(handler).generate(source, body())

    observation = caught.value.failure_observation
    assert observation is not None
    assert str(caught.value) == "provider_http_500"
    assert observation.reservation_id == source.reservation_id
    assert observation.attempt_id == source.attempt_id
    assert observation.quote_fingerprint == source.quote.fingerprint
    assert observation.provider == source.quote.provider_id
    assert observation.model == source.quote.provider_model
    assert observation.operation == source.quote.operation
    assert observation.input_sha256 == source.quote.input_sha256
    assert observation.http_status == 500
    assert observation.response_body_complete is True
    assert observation.response_body_observed_bytes == len(response_body)
    assert observation.response_body_sha256 == hashlib.sha256(response_body).hexdigest()
    assert observation.provider_request_id_sha256 == hashlib.sha256(b"request-123").hexdigest()
    assert observation.retry_after_seconds == 45
    assert "synthetic schema rejection" not in repr(observation)


def test_http_failure_observation_keeps_status_when_body_stream_truncates():
    source = grant(canonical(body()))
    first_body_chunk = b'{"error":"schema failed fake-never-real"}' + b"x" * 4_054
    second_body_chunk = b" and this suffix was not read"
    ticks = iter((0.0, 0.0, 0.0, 181.0))

    class SlowError(httpx.SyncByteStream):
        def __iter__(self):
            yield first_body_chunk
            yield second_body_chunk

    def handler(_):
        return httpx.Response(
            503,
            headers={"request-id": "request-456", "retry-after": "99999"},
            stream=SlowError(),
        )

    with pytest.raises(ProviderError) as caught:
        BoundedProviders(
            credentials={"gemini": "fake-never-real"},
            authorize=lambda _: None,
            clock=lambda: 200,
            monotonic=lambda: next(ticks, 181.0),
            transport=httpx.MockTransport(handler),
        ).generate(source, body())

    observation = caught.value.failure_observation
    assert observation is not None
    assert str(caught.value) == "provider_http_503"
    assert observation.http_status == 503
    assert observation.response_body_complete is False
    assert observation.response_body_observed_bytes == 4_096
    assert observation.response_body_sha256 is None
    assert observation.provider_request_id_sha256 == hashlib.sha256(b"request-456").hexdigest()
    assert observation.retry_after_seconds is None
    assert "fake-never-real" not in repr(observation)
    assert "fake-never-real" not in repr(caught.value)


def test_http_failure_observation_caps_oversized_body_and_drops_unsafe_metadata():
    source = grant(canonical(body()))
    private_body = b"fake-never-real" + b"x" * (MAX_ERROR_RESPONSE_BODY_BYTES + 1)

    def handler(_):
        return httpx.Response(
            429,
            headers={"x-request-id": "sk_live_synthetic_secret", "retry-after": "1.5"},
            content=private_body,
        )

    with pytest.raises(ProviderError) as caught:
        client(handler).generate(source, body())

    observation = caught.value.failure_observation
    assert observation is not None
    assert observation.http_status == 429
    assert observation.response_body_complete is False
    assert observation.response_body_observed_bytes == MAX_ERROR_RESPONSE_BODY_BYTES
    assert observation.response_body_sha256 is None
    assert (
        observation.provider_request_id_sha256
        == hashlib.sha256(b"sk_live_synthetic_secret").hexdigest()
    )
    assert b"sk_live_synthetic_secret" not in str(observation.as_dict()).encode()
    assert "sk_live_synthetic_secret" not in repr(observation)
    assert observation.retry_after_seconds is None
    assert "fake-never-real" not in repr(observation)


def test_transport_failure_has_no_http_observation():
    def handler(_):
        raise httpx.ReadTimeout("no response and no provider details may escape")

    with pytest.raises(ProviderError) as caught:
        client(handler).generate(grant(canonical(body())), body())

    assert caught.value.failure_observation is None


TEXT_ROUTES = ("gpt-6-luna", "gemini-2.5-flash")
FLEX_TEXT_ROUTES = ("gpt-6-luna:flex", "gemini-3.8-flash:flex")


def _text_answers(monkeypatch, model, *answers, takes=0, **options):
    """The waits taken and the tiers asked for a text request answered in turn; every
    request but the last takes ``takes`` seconds."""
    waits, sent, turns, now = [], [], list(answers), [200.0]

    def sleep(seconds):
        waits.append(seconds)
        now[0] += seconds

    monkeypatch.setattr(providers.time, "sleep", sleep)
    provider = "openai" if model.startswith("gpt") else "gemini"

    def handler(request):
        sent.append(json.loads(request.read()).get("service_tier"))
        answer = turns.pop(0)
        if turns:
            now[0] += takes
        if isinstance(answer, type):
            raise answer("synthetic")
        if isinstance(answer, httpx.Response):
            return answer
        if answer != 200:
            return httpx.Response(answer, json={"error": {"message": "synthetic"}})
        return httpx.Response(200, json={"output": [], "usage": {}})

    request_body = (
        prepare_openai_body(
            {
                "model": model,
                "max_completion_tokens": 256,
                "messages": [
                    {"role": "system", "content": OVERVIEW_MARKER + " synthetic"},
                    {"role": "user", "content": "Synthetic-only input"},
                ],
            },
            task="coaching",
        )
        if provider == "openai"
        else body()
    )
    source = grant(canonical(request_body), provider=provider, model=model)
    quote = replace(source.quote, expires_at_epoch=5_000)
    permission = replace(
        source.permission, quote_fingerprint=quote.fingerprint, expires_at_epoch=5_000
    )
    source = replace(source, quote=quote, permission=permission)
    adapter = client(handler)
    monkeypatch.setattr(adapter, "_clock", lambda: now[0])
    return waits, sent, lambda: adapter.generate(source, request_body, **options)


@pytest.mark.parametrize("model", TEXT_ROUTES)
@pytest.mark.parametrize("refused", [429, 500, 503, httpx.ConnectError, httpx.ConnectTimeout])
def test_a_refused_or_unsent_text_request_is_sent_again_by_itself(monkeypatch, model, refused):
    waits, sent, send = _text_answers(monkeypatch, model, refused, 200)
    assert send().data == {"output": [], "usage": {}}
    assert (waits, len(sent)) == ([2], 2)


@pytest.mark.parametrize("model", TEXT_ROUTES)
@pytest.mark.parametrize(
    "answer", [502, 504, 520, 402, 400, httpx.ReadTimeout, httpx.RemoteProtocolError]
)
def test_a_text_request_that_may_have_been_answered_is_sent_once(monkeypatch, model, answer):
    waits, sent, send = _text_answers(monkeypatch, model, answer, 200)
    with pytest.raises(ProviderError):
        send()
    assert (waits, len(sent)) == ([], 1)


@pytest.mark.parametrize("model", TEXT_ROUTES)
def test_a_text_request_refused_every_time_stops_with_the_last_refusal(monkeypatch, model):
    waits, sent, send = _text_answers(monkeypatch, model, 503, 429, 503, 200)
    with pytest.raises(ProviderError, match="^provider_http_503$") as caught:
        send()
    assert (waits, len(sent)) == ([2, 10], 3)
    assert caught.value.failure_observation is not None


def test_a_busy_gemini_text_request_waits_as_long_as_google_asks(monkeypatch):
    busy = {
        "code": 429,
        "message": "Synthetic quota refusal. Please check your plan and billing details.",
        "details": [{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "7.001s"}],
    }
    answers = (httpx.Response(429, json={"error": busy}), 200)
    waits, sent, send = _text_answers(monkeypatch, "gemini-2.5-flash", *answers)
    assert send().data == {"output": [], "usage": {}}
    assert (waits, len(sent)) == ([8], 2)


@pytest.mark.parametrize("model", FLEX_TEXT_ROUTES)
@pytest.mark.parametrize("first", [503, httpx.ReadTimeout, httpx.ConnectError])
def test_a_half_price_text_request_goes_on_at_normal_speed_and_is_sent_again_when_refused(
    monkeypatch, model, first
):
    waits, sent, send = _text_answers(monkeypatch, model, first, 429, httpx.ConnectError, 200)
    result = send()
    assert [tier == "flex" for tier in sent] == [True, False, False, False]
    assert waits == [2, 10]
    assert result.usage["serviceTierFlex"] == result.usage["flexFellBack"] == 1


@pytest.mark.parametrize("model", FLEX_TEXT_ROUTES)
def test_the_text_of_a_call_somebody_waits_for_never_enters_the_half_price_queue(
    monkeypatch, model
):
    waits, sent, send = _text_answers(monkeypatch, model, 503, 200, person_waits=True)
    result = send()
    # Refused while busy, it is sent again like any request at normal speed.
    assert ("flex" in sent, waits, len(sent)) == (False, [2], 2)
    assert result.usage == {"flexFellBack": 1}
    assert result.model == model


@pytest.mark.parametrize("model", TEXT_ROUTES)
def test_a_normal_text_route_is_the_same_whoever_waits(monkeypatch, model):
    _, sent, send = _text_answers(monkeypatch, model, 200, person_waits=True)
    assert send().usage == {}
    assert sent == ["default" if model.startswith("gpt") else None]


@pytest.mark.parametrize("model", FLEX_TEXT_ROUTES)
def test_a_half_price_text_request_without_an_answer_twice_is_never_sent_a_third_time(
    monkeypatch, model
):
    lost = httpx.ReadTimeout
    waits, sent, send = _text_answers(monkeypatch, model, lost, lost, 200)
    with pytest.raises(ProviderError, match="^provider_transport_or_response_failed$"):
        send()
    assert (waits, len(sent)) == ([], 2)


def test_a_text_request_goes_again_only_while_the_step_has_time_for_it(monkeypatch):
    # Ten minutes for an answer that never came leave time for one request at normal speed.
    lost, model = httpx.ReadTimeout, "gpt-6-luna:flex"
    waits, sent, send = _text_answers(monkeypatch, model, lost, 503, 200, takes=600)
    with pytest.raises(ProviderError, match="^provider_http_503$"):
        send()
    assert (waits, len(sent)) == ([], 2)
    assert providers.TEXT_REQUEST_SECONDS < inference_broker.MAX_TIMEOUT_SECONDS


def test_response_bound():
    with pytest.raises(ProviderError, match="too_large"):
        client(lambda _: httpx.Response(200, content=b"x" * (4 * 1024 * 1024 + 1))).generate(
            grant(canonical(body())), body()
        )


def test_scribe_native_text_and_unverified_identity_preserved():
    audio = b"synthetic-audio"
    g = grant(audio, provider="elevenlabs", model="scribe_v2", operation="transcribe_scribe_v2")

    def handler(request):
        assert str(request.url) == "https://api.elevenlabs.io/v1/speech-to-text"
        assert b"synthetic-audio" in request.read()
        return httpx.Response(
            200,
            json={
                "text": "नमस्ते  friend!",
                "words": [
                    {"text": "नमस्ते", "start": 0.0, "end": 0.5, "speaker_id": "speaker_0"},
                    {"text": "friend!", "start": 0.5, "end": 1.0, "speaker_id": "speaker_0"},
                ],
            },
        )

    transcript = scribe_transcript(
        client(handler).transcribe(g, audio),
        duration_ms=1000,
        source_sha256=g.quote.source.source_sha256,
    )
    assert transcript["raw_text"] == "नमस्ते  friend!"
    assert transcript["revision"] == transcript["raw_response_sha256"]
    assert transcript["segments"] == [
        {
            "id": "s1",
            "speaker_id": "speaker_0",
            "start_ms": 0,
            "end_ms": 1000,
            "text": "नमस्ते friend!",
        }
    ]
    assert transcript["alignment_to_audioatlas"] == "unverified"
    assert transcript["speaker_identity"] == "unverified_provider_labels"
    assert transcript["overlap_observed"] is False
    # Provider speaker labels are not physical channel assignments. The adapter
    # must keep the distinction explicit instead of inventing a channel mapping.
    assert all("channel" not in segment for segment in transcript["segments"])


def test_deepgram_nova3_uses_bounded_binary_request_and_normalizes_labels():
    audio = b"synthetic-audio"
    g = grant(audio, provider="deepgram", model="nova-3", operation="transcribe_deepgram_nova3")
    seen = []

    def handler(request):
        seen.append(request)
        assert request.headers["authorization"] == "Token fake-never-real"
        assert request.headers["content-type"] == "application/octet-stream"
        assert dict(request.url.params) == {
            "model": "nova-3",
            "language": "multi",
            "mip_opt_out": "true",
            "smart_format": "true",
            "punctuate": "true",
            "diarize": "true",
            "utterances": "true",
            "paragraphs": "true",
        }
        assert request.read() == audio
        return httpx.Response(
            200,
            headers={"dg-request-id": "deepgram-synthetic-request-1"},
            json={
                "results": {
                    "channels": [
                        {
                            "alternatives": [
                                {
                                    "transcript": "Hello, world.",
                                    "words": [
                                        {
                                            "word": "hello",
                                            "punctuated_word": "Hello,",
                                            "start": 0.0,
                                            "end": 0.5,
                                            "speaker": 0,
                                        },
                                        {
                                            "word": "world",
                                            "punctuated_word": "world.",
                                            "start": 0.5,
                                            "end": 1.0,
                                            "speaker": 0,
                                        },
                                    ],
                                }
                            ]
                        }
                    ]
                }
            },
        )

    result = client(handler).transcribe(g, audio)
    assert result.request_id == "deepgram-synthetic-request-1"
    transcript = deepgram_transcript(
        result,
        duration_ms=1000,
        source_sha256=g.quote.source.source_sha256,
    )
    assert len(seen) == 1
    assert transcript["raw_text"] == "Hello, world."
    assert transcript["segments"] == [
        {
            "id": "s1",
            "speaker_id": "speaker_0",
            "start_ms": 0,
            "end_ms": 1000,
            "text": "Hello, world.",
        }
    ]
    assert transcript["timebase_id"] == "deepgram-native-seconds"
    assert transcript["alignment_to_audioatlas"] == "unverified"
    assert transcript["speaker_identity"] == "unverified_provider_labels"


def test_deepgram_preserves_hinglish_text_switching_and_unverified_speakers():
    audio = b"synthetic-hinglish-audio"
    g = grant(audio, provider="deepgram", model="nova-3", operation="transcribe_deepgram_nova3")

    def handler(_):
        return httpx.Response(
            200,
            headers={"dg-request-id": "deepgram-hinglish-request-1"},
            json={
                "results": {
                    "channels": [
                        {
                            "alternatives": [
                                {
                                    "transcript": "Aap kal pricing discuss karenge? Haan, bilkul.",
                                    "words": [
                                        {"word": "Aap", "start": 0.0, "end": 0.4, "speaker": 0},
                                        {"word": "kal", "start": 0.4, "end": 0.7, "speaker": 0},
                                        {"word": "pricing", "start": 0.7, "end": 1.1, "speaker": 0},
                                        {"word": "discuss", "start": 1.1, "end": 1.5, "speaker": 0},
                                        {
                                            "word": "karenge?",
                                            "start": 1.5,
                                            "end": 1.9,
                                            "speaker": 0,
                                        },
                                        {"word": "Haan,", "start": 2.1, "end": 2.5, "speaker": 1},
                                        {"word": "bilkul.", "start": 2.5, "end": 2.9, "speaker": 1},
                                    ],
                                }
                            ]
                        }
                    ]
                }
            },
        )

    result = client(handler).transcribe(g, audio)
    normalized = deepgram_transcript(
        result,
        duration_ms=3_000,
        source_sha256=g.quote.source.source_sha256,
    )
    assert result.request_id == "deepgram-hinglish-request-1"
    assert normalized["raw_text"] == "Aap kal pricing discuss karenge? Haan, bilkul."
    assert [segment["speaker_id"] for segment in normalized["segments"]] == [
        "speaker_0",
        "speaker_1",
    ]
    assert normalized["segments"][0]["text"] == "Aap kal pricing discuss karenge?"
    assert normalized["segments"][1]["text"] == "Haan, bilkul."
    assert normalized["speaker_identity"] == "unverified_provider_labels"
    assert all("channel" not in segment for segment in normalized["segments"])


def _deepgram_from_response(payload, *, duration_ms=2_000):
    audio = b"synthetic-audio"
    g = grant(audio, provider="deepgram", model="nova-3", operation="transcribe_deepgram_nova3")

    def handler(_):
        return httpx.Response(200, json=payload)

    result = client(handler).transcribe(g, audio)
    return result, deepgram_transcript(
        result,
        duration_ms=duration_ms,
        source_sha256=g.quote.source.source_sha256,
    )


def test_deepgram_stably_sorts_valid_out_of_order_words_for_playback():
    payload = {
        "results": {
            "channels": [
                {
                    "alternatives": [
                        {
                            "transcript": "late first overlap middle",
                            "words": [
                                {"word": "late", "start": 1.0, "end": 1.4, "speaker": 0},
                                {"word": "first", "start": 0.0, "end": 0.8, "speaker": 1},
                                {"word": "overlap", "start": 0.5, "end": 0.9, "speaker": 1},
                                {"word": "middle", "start": 0.8, "end": 1.1, "speaker": 0},
                            ],
                        }
                    ]
                }
            ]
        }
    }

    result, normalized = _deepgram_from_response(payload)

    assert result.data == payload
    assert normalized["raw_text"] == "late first overlap middle"
    assert normalized["raw_response_sha256"] == result.response_sha256
    assert normalized["segments"] == [
        {
            "id": "s1",
            "speaker_id": "speaker_1",
            "start_ms": 0,
            "end_ms": 900,
            "text": "first overlap",
        },
        {
            "id": "s2",
            "speaker_id": "speaker_0",
            "start_ms": 800,
            "end_ms": 1400,
            "text": "middle late",
        },
    ]
    assert normalized["overlap_observed"] is True


@pytest.mark.parametrize(
    "word",
    [
        {"word": "negative", "start": -0.1, "end": 0.2, "speaker": 0},
        {"word": "backwards", "start": 0.7, "end": 0.2, "speaker": 0},
        {"word": "tail", "start": 1.0, "end": 2.1, "speaker": 0},
    ],
)
def test_deepgram_rejects_invalid_individual_timestamps(word):
    payload = {
        "results": {
            "channels": [
                {
                    "alternatives": [
                        {"transcript": "synthetic", "words": [word]},
                    ]
                }
            ]
        }
    }

    with pytest.raises(ProviderError, match="deepgram_timing_invalid"):
        _deepgram_from_response(payload, duration_ms=1_000)


def test_deepgram_rejects_nonfinite_individual_timestamps():
    audio = b"synthetic-audio"
    g = grant(audio, provider="deepgram", model="nova-3", operation="transcribe_deepgram_nova3")
    payload = {
        "results": {
            "channels": [
                {
                    "alternatives": [
                        {
                            "transcript": "synthetic",
                            "words": [{"word": "nonfinite", "start": float("nan"), "end": 0.2}],
                        }
                    ]
                }
            ]
        }
    }
    raw = json.dumps(payload, allow_nan=True).encode()
    result = ProviderResult(
        "deepgram",
        "nova-3",
        None,
        hashlib.sha256(raw).hexdigest(),
        raw,
        payload,
        input_sha256=g.quote.source.source_sha256,
    )

    with pytest.raises(ProviderError, match="deepgram_timing_invalid"):
        deepgram_transcript(result, duration_ms=1_000, source_sha256=g.quote.source.source_sha256)


def _scribe_from_response(payload, *, duration_ms=1000):
    audio = b"synthetic-audio"
    g = grant(audio, provider="elevenlabs", model="scribe_v2", operation="transcribe_scribe_v2")

    def handler(_):
        return httpx.Response(200, json=payload)

    result = client(handler).transcribe(g, audio)
    return scribe_transcript(
        result,
        duration_ms=duration_ms,
        source_sha256=g.quote.source.source_sha256,
    )


def test_scribe_output_remains_bound_to_the_exact_source_hash():
    audio = b"synthetic-audio"
    g = grant(audio, provider="elevenlabs", model="scribe_v2", operation="transcribe_scribe_v2")

    def handler(_):
        return httpx.Response(200, json={"text": "x", "words": []})

    result = client(handler).transcribe(g, audio)
    with pytest.raises(ProviderError):
        scribe_transcript(result, duration_ms=1000, source_sha256="b" * 64)


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ({}, "scribe_transcript_invalid"),
        ({"text": "x", "words": "not-a-list"}, "scribe_words_invalid"),
        ({"text": "x", "words": [{"text": 3, "start": 0, "end": 1}]}, "scribe_word_invalid"),
        ({"text": "x", "words": [{"text": "x", "start": -0.1, "end": 1}]}, "scribe_timing_invalid"),
        (
            {"text": "x", "words": [{"text": "x", "start": 0.5, "end": 0.1}]},
            "scribe_timing_invalid",
        ),
        ({"text": "x", "words": [{"text": "x", "start": 0, "end": 2.1}]}, "scribe_timing_invalid"),
        (
            {"text": "x", "words": [{"text": "x", "start": 0, "end": 0.5, "speaker_id": 4}]},
            "scribe_speaker_invalid",
        ),
    ],
)
def test_scribe_bad_response_shapes_fail_closed(payload, message):
    with pytest.raises(ProviderError, match=message):
        _scribe_from_response(payload)


def test_scribe_preserves_overlapping_native_words_without_shrinking_timing():
    transcript = _scribe_from_response(
        {
            "text": "x y",
            "words": [
                {"text": "x", "start": 0, "end": 0.9},
                {"text": "y", "start": 0.5, "end": 0.6},
            ],
        }
    )
    assert transcript["overlap_observed"] is True
    assert transcript["segments"][0]["start_ms"] == 0
    assert transcript["segments"][0]["end_ms"] == 900


def test_scribe_rejects_mutable_audio_payload_before_network():
    audio = bytearray(b"synthetic-audio")
    g = grant(
        bytes(audio),
        provider="elevenlabs",
        model="scribe_v2",
        operation="transcribe_scribe_v2",
    )
    with pytest.raises(ProviderError):
        client(lambda _: pytest.fail("mutable audio dispatched")).transcribe(g, audio)


def test_cross_source_scribe_and_oversized_output_budget_rejected():
    g = grant(b"audio", provider="elevenlabs", model="scribe_v2", operation="transcribe_scribe_v2")
    with pytest.raises(ProviderError):
        client(lambda _: pytest.fail("network called")).transcribe(g, b"other audio")
    invalid = {**body(), "generationConfig": {"maxOutputTokens": 9000}}
    with pytest.raises(ProviderError, match="budget"):
        client(lambda _: pytest.fail("network called")).generate(grant(canonical(invalid)), invalid)


def test_scribe_rejects_audio_over_shared_provider_limit_before_network():
    audio = b"a" * (MAX_AUDIO_BYTES + 1)
    reservation = grant(
        audio,
        provider="elevenlabs",
        model="scribe_v2",
        operation="transcribe_scribe_v2",
    )

    with pytest.raises(ProviderError, match="audio_or_model_invalid"):
        client(lambda _: pytest.fail("oversized audio dispatched")).transcribe(reservation, audio)
