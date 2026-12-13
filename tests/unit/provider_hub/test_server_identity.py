"""Fictional identity protocol only; no identity files, credentials or provider calls."""

from __future__ import annotations

import json
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.ai_spend import policy
from ac_platform.ask_dipak.chat_http import rendered
from ac_platform.provider_hub import plans
from ac_platform.provider_hub import server_identity as source
from ac_platform.provider_hub.adapters import Answer, Event, Failure, Request, Usage


def test_cap_is_dedicated_and_cannot_exceed_the_owner_ceiling() -> None:
    for environment in policy.ENVIRONMENTS:
        assert policy.defaults(environment)["feature_caps_inr"]["ask_dipak"] == 500
        assert (
            policy.validate(environment, {"feature_caps_inr": {"ask_dipak": 0}})[
                "feature_caps_inr"
            ]["ask_dipak"]
            == 0
        )
        with pytest.raises(policy.SettingsError):
            policy.validate(environment, {"feature_caps_inr": {"ask_dipak": 501}})


@pytest.mark.parametrize("reflection", ["literal", "escaped", "tool", "token", "none"])
def test_credentials_cannot_escape_child_in_text_tools_or_escaped_json(
    monkeypatch: Any,
    reflection: str,
) -> None:
    key, token = 'fictional-gemini-key-"-sentinel', "fictional-identity-token"
    environment = {
        "GEMINI_API_KEY": key,
        "INFISICAL_TOKEN": token,
        "AC_DATABASE_URL": "fictional-must-be-cleared",
    }
    monkeypatch.setattr(source, "os", SimpleNamespace(environ=environment))

    def adapter(connection: Any) -> Any:
        assert environment == {} and connection.key == key
        text = {"literal": key, "escaped": json.dumps({"value": key}), "token": token}.get(
            reflection, "Synthetic guidance"
        )
        tools = (
            [{"function": {"arguments": json.dumps({"value": key})}}]
            if reflection == "tool"
            else []
        )
        return SimpleNamespace(chat=lambda request: Answer(text, tools, Usage(12, 5)))

    monkeypatch.setattr(source, "GeminiAdapter", adapter)
    request = Request(source.MODEL, [{"role": "user", "content": "synthetic"}], max_tokens=1024)
    output = source.provider_child(json.dumps({"request": asdict(request)}).encode())
    assert key.encode() not in output and token.encode() not in output
    assert ("answer" in json.loads(output)) == (reflection == "none")


@pytest.mark.parametrize(
    "feature,model,marker",
    [
        ("call_data.fast", source.MODEL, source.MARKER),
        ("ask_dipak", "another-model", source.MARKER),
        ("ask_dipak", source.MODEL, "some-envelope"),
    ],
)
def test_reference_cannot_authorize_other_features_models_or_key_material(
    feature: str,
    model: str,
    marker: str,
) -> None:
    row = SimpleNamespace(
        id=uuid4(),
        retired_at=None,
        meta=source.reference_meta("staging", "a" * 64),
        sealed=marker,
        seal_key_id=source.SEAL_ID,
    )
    with pytest.raises(Failure):
        plans._candidate(row, model, "staging", plans.Source(uuid4(), feature, "b" * 64))


def test_expired_pending_has_stable_fallback_and_never_requires_redispatch() -> None:
    fallback = {"id": "fixed-assistant", "role": "assistant", "text": "Stored lesson"}
    user = {
        "id": "fixed-user",
        "role": "user",
        "text": "Question",
        "_pending": {
            "until": (datetime.now(UTC) - timedelta(seconds=1)).isoformat(),
            "fallback": fallback,
        },
    }
    first, second = rendered([user]), rendered([user])
    assert first == second and first[-1] == fallback and "_pending" not in first[0]
    assert "_pending" in user  # pure history read


def test_source_is_off_by_default_and_does_not_inspect_service_or_identity(
    monkeypatch: Any,
) -> None:
    from ac_platform.application.settings import Settings
    from ac_platform.provider_hub import features, mentor

    settings = Settings(_env_file=None)
    assert settings.ask_dipak_gemini_enabled is False
    expected = object()
    monkeypatch.setattr(features, "from_settings", lambda settings: expected)
    monkeypatch.setattr(source, "GeminiRuntime", lambda settings: pytest.fail("activation is off"))
    assert mentor.runtime_for(settings) is expected


@pytest.mark.parametrize("change", ["release", "environment", "tenant", "bootstrap", "path"])
def test_launcher_rejects_mismatched_release_environment_and_identity_scope(
    monkeypatch: Any,
    change: str,
) -> None:
    from pathlib import Path

    from ac_platform.conversation_intelligence.service_config import ProviderLauncherConfig

    tenant = uuid4()
    instance = source.GeminiRuntime.__new__(source.GeminiRuntime)
    instance.tenant, instance.environment = tenant, "staging"
    instance.path, instance.sha256 = Path("/nonexistent/config"), "a" * 64
    instance.settings = SimpleNamespace(
        ask_dipak_gemini_enabled=True, external_side_effects_hold=False, release_id="b" * 40
    )
    service = SimpleNamespace(
        environment="staging",
        operations_tenant_id=tenant,
        release_id="b" * 40,
        bootstrap_only=False,
        providers=[
            ProviderLauncherConfig(
                credential_ref="ref:gemini",
                provider_id="gemini",
                executable="/opt/infisical",
                project_ref="fictional-project",
                environment_ref="test",
                secret_path_ref="/sales-xray-test/gemini",  # noqa: S106 - nonsecret reference
                token_file_ref="/different/identity/token"
                if change == "path"
                else "/run/ac-sales-xray/identities/gemini/token",
            )
        ],
    )
    if change == "release":
        service.release_id = "c" * 40
    if change == "environment":
        service.environment = "production"
    if change == "tenant":
        service.operations_tenant_id = uuid4()
    if change == "bootstrap":
        service.bootstrap_only = True

    def load(path: Any, sha: str) -> Any:
        assert path == instance.path and sha == instance.sha256
        return service

    monkeypatch.setattr(source, "load_service_config", load)
    with pytest.raises(Failure, match="server_identity_unavailable"):
        instance.launcher()


def test_real_joined_provider_child_clears_inherited_credentials() -> None:
    import asyncio
    import sys

    from ac_platform.conversation_intelligence.inference_broker import (
        _run_subprocess,
        _safe_child_environment,
    )

    script = """
import os, sys
from ac_platform.provider_hub import server_identity as s
from ac_platform.provider_hub.adapters import Answer, Usage
assert 'AC_DATABASE_URL' not in os.environ
os.environ['GEMINI_API_KEY'] = 'fictional-child-key'
os.environ['INFISICAL_TOKEN'] = 'fictional-service-token'
class Synthetic:
    def __init__(self, connection):
        assert connection.key == 'fictional-child-key'
        assert not os.environ
    def chat(self, request):
        return Answer('Synthetic guidance', [], Usage(10, 5))
s.GeminiAdapter = Synthetic
sys.stdout.buffer.write(s.provider_child(sys.stdin.buffer.read(s.MAX_BYTES + 1)))
"""
    request = Request(source.MODEL, [{"role": "user", "content": "synthetic"}], max_tokens=1024)
    result = asyncio.run(
        _run_subprocess(
            (sys.executable, "-c", script),
            json.dumps({"request": asdict(request)}).encode(),
            environment=_safe_child_environment(),
            timeout_seconds=10,
            max_output_bytes=4096,
        )
    )
    assert json.loads(result)["answer"]["text"] == "Synthetic guidance"
    assert b"fictional-child-key" not in result and b"fictional-service-token" not in result


def test_gemini_source_requests_low_thinking_with_a_bounded_total_output() -> None:
    from ac_platform.provider_hub.adapters import Connection

    adapter = source.GeminiAdapter(
        Connection("fictional", "gemini", source.features_base(), "synthetic")
    )
    request = Request(source.MODEL, [{"role": "user", "content": "synthetic"}], max_tokens=1024)
    for streaming in (False, True):
        suffix, body = adapter.payload(request, stream=streaming)
        assert body["generationConfig"] == {
            "maxOutputTokens": 1024,
            "thinkingConfig": {"thinkingLevel": "low"},
        }
        assert ("streamGenerateContent?alt=sse" in suffix) == streaming


def test_real_manifest_hash_is_pinned_without_opening_any_identity_or_database_file(
    tmp_path: Any,
    monkeypatch: Any,
) -> None:
    from uuid import UUID

    from ac_platform.conversation_intelligence import service_config
    from tests.unit.conversation_intelligence.test_service_config import manifest, write_config

    value = manifest(tmp_path)
    value["providers"] = [
        {
            "credential_ref": "ref:credential/gemini/v1",
            "provider_id": "gemini",
            "executable": "/opt/infisical",
            "project_ref": "fictional-project",
            "environment_ref": "test",
            "secret_path_ref": "/sales-xray-test/gemini",
            "token_file_ref": "/run/ac-sales-xray/identities/gemini/token",
        }
    ]
    path, sha = write_config(tmp_path, value)
    instance = source.GeminiRuntime.__new__(source.GeminiRuntime)
    instance.path, instance.sha256 = path, sha
    instance.tenant, instance.environment = UUID(value["operations_tenant_id"]), "staging"
    instance.settings = SimpleNamespace(
        ask_dipak_gemini_enabled=True,
        external_side_effects_hold=False,
        release_id=value["release_id"],
    )
    original_open, opened = service_config.os.open, []

    def only_manifest(path_to_open: Any, *args: Any, **kwargs: Any) -> Any:
        assert str(path_to_open) == str(path), "only nonsecret manifest may be opened"
        opened.append(str(path_to_open))
        return original_open(path_to_open, *args, **kwargs)

    monkeypatch.setattr(service_config.os, "open", only_manifest)
    assert str(instance.launcher().token_file_ref) == value["providers"][0]["token_file_ref"]
    assert opened == [str(path)]
    path.write_bytes(path.read_bytes() + b" ")
    with pytest.raises(Failure, match="server_identity_unavailable"):
        instance.launcher()


@pytest.mark.parametrize("reflected", [False, True])
def test_stream_checks_a_split_credential_before_preview_and_preserves_final_usage(
    monkeypatch: Any, reflected: bool
) -> None:
    key = "fictional-credential"
    environment = {"GEMINI_API_KEY": key, "INFISICAL_TOKEN": "fictional-service"}
    monkeypatch.setattr(source, "os", SimpleNamespace(environ=environment))
    beginning = "Start by asking what the customer compared your pricing with"
    tail = " before talking about a discount."
    previews: list[str] = []

    def stream(request: Request):
        if reflected:
            yield Event("text", "The fictional answer starts and repeats the fictional-")
            yield Event("text", "credential here. It should never appear anywhere.")
        else:
            yield Event("text", beginning)
            assert previews and beginning.startswith(previews[0])
            yield Event("text", tail)
        yield Event("usage", Usage(100, 3))
        yield Event("finish", "STOP")
        yield Event("usage", Usage(100, 21))

    monkeypatch.setattr(source, "GeminiAdapter", lambda _: SimpleNamespace(stream=stream))
    request = Request(source.MODEL, [], max_tokens=1024)
    output = source.provider_child(
        json.dumps({"request": asdict(request), "preview": True}).encode(),
        previews.append,
    )
    assert key.encode() not in output
    if reflected:
        # The first preview may contain the harmless words before the split key,
        # but no part of the key's unfinished word and no final answer escape.
        assert all("fictional-" not in text for text in previews)
        assert "answer" not in json.loads(output)
    else:
        reply = json.loads(output)["answer"]
        assert reply["text"] == beginning + tail
        assert reply["usage"]["output_tokens"] == 21
        assert len(previews) == 1


def test_stream_requires_a_terminal_candidate_and_does_not_bill_partial_usage() -> None:
    latest = Event("usage", Usage(100, 3))
    with pytest.raises(Failure, match="provider_response_invalid"):
        source.stream_answer(
            SimpleNamespace(stream=lambda _: iter([latest])),
            Request(source.MODEL, []),
            [],
            lambda _: None,
        )
    answer = source.stream_answer(
        SimpleNamespace(stream=lambda _: iter([latest, Event("finish", "STOP")])),
        Request(source.MODEL, []),
        [],
        lambda _: None,
    )
    assert answer.usage == Usage()


@pytest.mark.asyncio
async def test_joined_child_exposes_first_frame_before_exit() -> None:
    import asyncio
    import sys

    from ac_platform.conversation_intelligence.inference_broker import (
        _run_subprocess,
        _safe_child_environment,
    )

    first_line: asyncio.Future[bytes] = asyncio.get_running_loop().create_future()
    commands = (
        "import sys, time; sys.stdin.buffer.read(); "
        "print('preview frame', flush=True); time.sleep(0.6); print('finished', end='')"
    )

    def received(line: bytes) -> None:
        first_line.set_result(line)

    task = asyncio.create_task(
        _run_subprocess(
            (sys.executable, "-c", commands),
            b"{}",
            environment=_safe_child_environment(),
            timeout_seconds=5,
            max_output_bytes=64,
            on_first_line=received,
        )
    )
    assert await asyncio.wait_for(first_line, 3) == b"preview frame"
    assert not task.done()
    assert await task == b"preview frame\nfinished"


def test_preview_preserves_plain_guidance_when_formatted_or_followed_by_a_number() -> None:
    preview = source.safe_preview(
        "**Try this:** “Ask what the customer compared your price with.” Then offer 3 examples.",
        [],
    )
    assert preview == "Try this: “Ask what the customer compared your price with.” Then offer"
