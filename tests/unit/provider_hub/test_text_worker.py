"""Synthetic route child IO, error bounds, launch scope and pinned approval tests."""

from __future__ import annotations

import asyncio
import hashlib
import json
import sys
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from ac_platform.conversation_intelligence.inference_broker import (
    _run_subprocess,
    _safe_child_environment,
)
from ac_platform.conversation_intelligence.service_config import ProviderHubLauncherConfig
from ac_platform.lead_desk.ai_replies.cli import _arguments
from ac_platform.provider_hub import lead_replies, text_worker
from ac_platform.provider_hub.adapters import Answer, Connection, Failure, Request, Usage

KEY = "fictional-isolated-route-key"  # noqa: S105 - synthetic only
CONNECTION = Connection(str(uuid4()), "openai", "https://api.openai.com/v1", KEY)
REQUEST = Request("synthetic-model", [{"role": "user", "content": "synthetic"}], max_tokens=20)


@pytest.mark.parametrize(
    "error,retryable",
    [
        ("provider_http_429", True),
        ("provider_http_503", True),
        ("provider_http_500", False),
        ("provider_transport_uncertain", False),
        ("provider_timeout", False),
    ],
)
def test_only_explicit_rejected_requests_can_reach_a_fallback(
    monkeypatch: Any,
    error: str,
    retryable: bool,
) -> None:
    async def run(*args: Any, **kwargs: Any) -> bytes:
        return json.dumps({"error": error}).encode()

    monkeypatch.setattr(text_worker, "_run_subprocess", run)
    with pytest.raises(Failure) as stopped:
        text_worker.IsolatedText(CONNECTION).chat(REQUEST)
    assert stopped.value.code == error and stopped.value.retryable == retryable


@pytest.mark.parametrize(
    "output",
    [
        b"not json",
        b"{}",
        b'{"error":"secret with spaces"}',
        b'{"answer":{"text":"ok","tools":[],"finish":null,"usage":{"input_tokens":-1}}}',
    ],
)
def test_bad_child_output_is_unknown_and_never_logged(
    monkeypatch: Any, output: bytes, caplog: Any
) -> None:
    async def run(*args: Any, **kwargs: Any) -> bytes:
        return output

    monkeypatch.setattr(text_worker, "_run_subprocess", run)
    with pytest.raises(Failure, match="provider_transport_uncertain"):
        text_worker.IsolatedText(CONNECTION).chat(REQUEST)
    assert output.decode() not in caplog.text


def test_fixed_module_single_key_payload_and_no_inherited_secrets(monkeypatch: Any) -> None:
    monkeypatch.setenv("AC_DATABASE_URL", "fictional-db")
    monkeypatch.setenv("AC_INTEGRATIONS_SEAL_KEY", "fictional-master")
    monkeypatch.setenv("GEMINI_API_KEY", "fictional-other-provider")
    expected = Answer("synthetic", [], Usage(2, 1))

    async def run(argv: Any, payload: bytes, **options: Any) -> bytes:
        assert argv == (sys.executable, "-m", text_worker.MODULE)
        body = json.loads(payload)
        assert body == {"connection": asdict(CONNECTION), "request": asdict(REQUEST)}
        assert not {"AC_DATABASE_URL", "AC_INTEGRATIONS_SEAL_KEY", "GEMINI_API_KEY"}.intersection(
            options["environment"]
        )
        assert options["max_output_bytes"] == text_worker.MAX_BYTES
        return json.dumps({"answer": asdict(expected)}).encode()

    monkeypatch.setattr(text_worker, "_run_subprocess", run)
    assert text_worker.IsolatedText(CONNECTION).chat(REQUEST) == expected


def test_real_joined_child_receives_no_parent_credentials(monkeypatch: Any) -> None:
    """Hosted real subprocess, fictional adapter injected in child; no HTTP."""
    monkeypatch.setenv("AC_DATABASE_URL", "fictional-db")
    monkeypatch.setenv("AC_INTEGRATIONS_SEAL_KEY", "fictional-master")
    monkeypatch.setenv("OPENAI_API_KEY", "fictional-inherited-key")
    script = """
import json, os, sys
from ac_platform.provider_hub import text_worker as w
from ac_platform.provider_hub.adapters import Answer, Usage
class Synthetic:
    def __init__(self, connection):
        assert connection.key == 'fictional-isolated-route-key'
        blocked = {'AC_DATABASE_URL', 'AC_INTEGRATIONS_SEAL_KEY', 'OPENAI_API_KEY'}
        assert not blocked & os.environ.keys()
    def chat(self, request):
        return Answer('synthetic', [], Usage(2, 1))
w.HttpAdapter = Synthetic
sys.stdout.buffer.write(w.child(sys.stdin.buffer.read(w.MAX_BYTES + 1)))
"""
    output = asyncio.run(
        _run_subprocess(
            (sys.executable, "-c", script),
            json.dumps({"connection": asdict(CONNECTION), "request": asdict(REQUEST)}).encode(),
            environment=_safe_child_environment(),
            timeout_seconds=10,
            max_output_bytes=1024,
        )
    )
    assert json.loads(output)["answer"]["text"] == "synthetic"
    assert KEY.encode() not in output


def test_child_never_emits_transport_exception_text(monkeypatch: Any, caplog: Any) -> None:
    def broken(connection: Any) -> Any:
        raise RuntimeError(KEY)

    monkeypatch.setattr(text_worker, "HttpAdapter", broken)
    output = text_worker.child(
        json.dumps({"connection": asdict(CONNECTION), "request": asdict(REQUEST)}).encode()
    )
    assert json.loads(output) == {"error": "provider_transport_uncertain"}
    assert KEY not in output.decode() + caplog.text


@pytest.mark.parametrize(
    "flags",
    [
        ["--route-approval", "/synthetic.json"],
        ["--route-approval-sha256", "0" * 64],
        ["--route-approval", "/synthetic.json", "--route-approval-sha256", "0" * 64, "--inner"],
        [
            "--route-approval",
            "/synthetic.json",
            "--route-approval-sha256",
            "0" * 64,
            "--token-file",
            "/synthetic-token",
        ],
    ],
)
def test_route_orchestrator_cannot_be_a_native_secret_child(flags: list[str]) -> None:
    with pytest.raises(SystemExit):
        _arguments(
            [
                "--service-config",
                "/synthetic-config",
                "--database-url-file",
                "/synthetic-db",
                *flags,
            ]
        )


def test_pinned_approval_rechecks_file_release_environment_and_never_reads_master_at_admission(
    tmp_path: Path,
) -> None:
    tenant = uuid4()
    master_path = tmp_path / "master-does-not-exist"
    config = SimpleNamespace(
        release_id="a" * 40,
        operations_tenant_id=tenant,
        environment="staging",
        providers=[
            ProviderHubLauncherConfig(
                mode="provider_hub",
                provider_id="gemini",
                credential_ref="ref:ai-hub/" + str(uuid4()),
                master_key_file=str(master_path),
            )
        ],
    )
    document = {
        "schema_version": "ac.ai.lead_reply_routes/1",
        "release_id": "a" * 40,
        "operations_tenant_id": str(tenant),
        "environment": "staging",
        "approval_ref": "synthetic/1",
        "expires_at_epoch": 1900000000,
        "usd_to_inr": "90",
        "max_input_bytes": 10000,
        "max_output_tokens": 20,
        "scopes": [
            {
                "tenant_id": str(uuid4()),
                "settings_revision": 1,
                "organisation_settings_sha256": "b" * 64,
                "modes": ["try"],
                "channels": ["whatsapp"],
                "destinations": [
                    {
                        "connection_id": str(uuid4()),
                        "provider": "openai",
                        "kind": "openai",
                        "base_url": "https://api.openai.com/v1",
                        "model": "synthetic",
                        "max_cost_usd": ".1",
                        "input_rate": "2",
                        "output_rate": "8",
                    }
                ],
            }
        ],
    }
    path = tmp_path / "approval.json"
    path.write_text(json.dumps(document))
    sha = hashlib.sha256(path.read_bytes()).hexdigest()
    runtime = lead_replies.from_files(None, config=config, path=path, sha256=sha)  # type: ignore[arg-type]
    assert runtime.approval().release_id == config.release_id and not master_path.exists()
    path.write_text(path.read_text() + " ")
    with pytest.raises(Failure, match="route_approval_unavailable"):
        runtime.approval()
    path.write_text(json.dumps(document))
    config.environment = "production"
    with pytest.raises(Failure, match="route_approval_unavailable"):
        runtime.approval()
