"""Synthetic speech HTTP, shared native contract and isolated parent/child execution."""

from __future__ import annotations

import hashlib
import io
import json
import os
import wave
from pathlib import Path
from typing import Any

import httpx
import pytest

from ac_platform.conversation_intelligence.inference_broker import (
    InferenceBrokerError,
    ProcessInferenceBroker,
    _child_execute,
)
from ac_platform.conversation_intelligence.providers import BoundedProviders
from ac_platform.provider_hub.adapters import BASES, MAX_BYTES, Connection, Failure, Request, Usage
from ac_platform.provider_hub.classic import HubLauncher
from ac_platform.provider_hub.control import binding
from ac_platform.provider_hub.speech import MODELS, SpeechAdapter, native_speech, synthetic_audio
from tests.unit.conversation_intelligence.test_providers import grant
from tests.unit.provider_hub.test_classic import (
    MASTER,
    REFERENCE,
    SECRET,
    TENANT,
    Database,
    row,
)


def document(provider: str, text: str = "") -> dict[str, Any]:
    if provider == "elevenlabs":
        return {"text": text, "words": []}
    return {"results": {"channels": [{"alternatives": [{"transcript": text, "words": []}]}]}}


def adapter(provider: str, handle: Any) -> SpeechAdapter:
    return SpeechAdapter(
        Connection("synthetic", provider, "", SECRET),
        transport=httpx.MockTransport(handle),
        resolve=lambda _: "93.184.216.34",
    )


def test_speech_probe_is_only_generated_quarter_second_silence() -> None:
    with wave.open(io.BytesIO(synthetic_audio())) as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (1, 2, 16000)
        assert audio.getnframes() == 4000
        assert audio.readframes(4000) == b"\x00\x00" * 4000


@pytest.mark.parametrize("provider", MODELS)
def test_speech_model_discovery_and_probe_use_fixed_native_headers_and_payload(
    provider: str, caplog: pytest.LogCaptureFixture
) -> None:
    model = next(iter(MODELS[provider]))
    requests = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        host = httpx.URL(BASES[provider]).host
        assert request.url.host == "93.184.216.34"
        assert request.headers["host"] == request.extensions["sni_hostname"] == host
        assert SECRET not in str(request.url) and SECRET.encode() not in request.content
        assert request.headers["xi-api-key" if provider == "elevenlabs" else "authorization"] == (
            SECRET if provider == "elevenlabs" else "Token " + SECRET
        )
        if request.method == "GET":
            result: Any = (
                [{"model_id": model}, {"model_id": "tts-model"}, {"model_id": SECRET}]
                if provider == "elevenlabs"
                else {
                    "stt": [{"canonical_name": model, "batch": True}, {"name": SECRET}],
                    "tts": [{"canonical_name": "tts-model"}],
                }
            )
            return httpx.Response(200, json=result)
        options = native_speech(provider, model)
        assert request.url.path.endswith(options.suffix)
        if provider == "deepgram":
            assert dict(request.url.params) == options.params
            assert request.content == synthetic_audio()
            assert request.headers["content-type"] == "audio/wav"
        else:
            assert request.headers["content-type"].startswith("multipart/form-data;")
            assert b'filename="probe.wav"' in request.content
            assert synthetic_audio() in request.content
            for name, value in options.fields.items():
                assert f'name="{name}"'.encode() in request.content
                assert value.encode() in request.content
        return httpx.Response(200, json=document(provider))

    native = adapter(provider, handle)
    assert native.models() == [model]
    result = native.test(model)
    assert result.text == "" and result.usage == Usage()
    assert len(requests) == 2
    assert SECRET not in repr(result) + caplog.text
    with pytest.raises(Failure, match="provider_requires_audio"):
        native.chat(Request(model, []))


@pytest.mark.parametrize("provider", MODELS)
@pytest.mark.parametrize("status", [301, 401, 429, 503])
def test_speech_errors_are_safe_and_never_retried(provider: str, status: int) -> None:
    requests = []

    def handle(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(status, text=SECRET, headers={"location": "https://other.invalid"})

    with pytest.raises(Failure, match=f"^provider_http_{status}$") as failed:
        adapter(provider, handle).test(next(iter(MODELS[provider])))
    assert len(requests) == 1 and SECRET not in str(failed.value)


@pytest.mark.parametrize("provider", MODELS)
@pytest.mark.parametrize("result", ["reflect", "escaped", "large", "shape", "transport"])
def test_speech_probe_rejects_reflection_invalid_or_unbounded_output(
    provider: str, result: str, caplog: pytest.LogCaptureFixture
) -> None:
    def handle(request: httpx.Request) -> httpx.Response:
        if result == "transport":
            raise httpx.ReadTimeout(SECRET)
        if result == "large":
            return httpx.Response(200, content=b"x" * (MAX_BYTES + 1))
        data = document(provider, SECRET) if result in {"reflect", "escaped"} else {}
        encoded = json.dumps(data)
        if result == "escaped":
            encoded = encoded.replace(SECRET, "".join(f"\\u{ord(c):04x}" for c in SECRET))
        return httpx.Response(200, content=encoded.encode())

    with pytest.raises(Failure) as failed:
        adapter(provider, handle).test(next(iter(MODELS[provider])))
    assert SECRET not in str(failed.value) + caplog.text


def test_elevenlabs_tts_only_catalogue_requires_manual_scribe_and_actual_probe() -> None:
    native = adapter("elevenlabs", lambda _: httpx.Response(200, json=[{"model_id": "tts-only"}]))
    assert native.models() is None
    with pytest.raises(Failure, match="provider_speech_model_unsupported"):
        native.test("tts-only")


@pytest.mark.parametrize("provider", MODELS)
def test_speech_binding_refuses_custom_or_mislabeled_destination(provider: str) -> None:
    body = {"provider": provider, "kind": provider, "key": SECRET}
    assert binding(body).base_url == BASES[provider]
    for changed in ({"base_url": "https://other.invalid/v1"}, {"provider": "custom"}):
        with pytest.raises(Failure):
            binding({**body, **changed})


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", MODELS)
@pytest.mark.parametrize("status", [200, 401, "escaped-key"])
async def test_speech_hub_parent_child_native_http_and_attribution(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    provider: str,
    status: int | str,
) -> None:
    model = next(iter(MODELS[provider]))
    options = native_speech(provider, model)
    payload = synthetic_audio()
    reservation = grant(payload, provider=provider, model=model, operation=options.operation)
    path = tmp_path / "master"
    path.write_text(MASTER)
    path.chmod(0o600)
    database = Database(
        row(
            meta={
                "provider": provider,
                "kind": provider,
                "base_url": BASES[provider],
                "tested": True,
                "models": [model],
            }
        )
    )
    seen: list[httpx.Request] = []
    retained: list[dict[str, str]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert str(request.url).startswith(BASES[provider] + options.suffix)
        if provider == "deepgram":
            assert request.content == payload
            assert dict(request.url.params) == options.params
            assert request.headers["authorization"] == "Token " + SECRET
        else:
            assert payload in request.content
            assert request.headers["xi-api-key"] == SECRET
            for name, value in options.fields.items():
                assert (
                    f'name="{name}"'.encode() in request.content
                    and value.encode() in request.content
                )
        if status == "escaped-key":
            raw = json.dumps(document(provider, SECRET)).replace(
                SECRET, "".join(f"\\u{ord(c):04x}" for c in SECRET)
            )
            return httpx.Response(200, content=raw.encode())
        return httpx.Response(
            status, json=document(provider, "synthetic"), headers={"request-id": "speech-probe"}
        )

    def bounded(**kwargs: Any) -> BoundedProviders:
        assert kwargs["credentials"] == {provider: SECRET}
        return BoundedProviders(**kwargs, clock=lambda: 200, transport=httpx.MockTransport(handle))

    async def runner(argv: Any, frame: bytes, *, environment: Any, **kwargs: Any) -> bytes:
        retained.append(environment)
        assert set(environment).isdisjoint({"AC_DATABASE_URL", "AC_INTEGRATIONS_SEAL_KEY"})
        assert SECRET not in repr(argv) and SECRET.encode() not in frame
        with monkeypatch.context() as child:
            child.setattr(os, "environ", dict(environment))
            child.setattr(
                "ac_platform.conversation_intelligence.inference_broker.BoundedProviders", bounded
            )
            return _child_execute(frame)

    broker = ProcessInferenceBroker(
        credential_loader=HubLauncher(provider, REFERENCE, path).loader(
            lambda: database, tenant_id=TENANT, environment="test"
        ),
        runner=runner,
    )
    if status == 200:
        result = await broker.execute(reservation, payload)
        assert (result.provider, result.model) == (provider, model)
        assert result.input_sha256 == hashlib.sha256(payload).hexdigest()
        assert result.data == document(provider, "synthetic") and result.usage == {}
        assert SECRET not in repr(result)
    else:
        code = "provider_response_invalid" if status == "escaped-key" else "provider_http_401"
        with pytest.raises(InferenceBrokerError, match=f"^{code}$"):
            await broker.execute(reservation, payload)
    assert len(seen) == 1
    assert all(not name.endswith("API_KEY") for name in retained[0])
    assert SECRET not in caplog.text
