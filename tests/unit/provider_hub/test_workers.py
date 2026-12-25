"""Synthetic native launch, exact admission and credential isolation tests."""

from __future__ import annotations

import base64
import importlib
import json
from argparse import Namespace
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import httpx
import pytest

from ac_platform.integrations import sealed
from ac_platform.lead_desk.ai_replies import claude_key
from ac_platform.provider_hub import envelope, runtime, workers
from ac_platform.provider_hub.adapters import BASES, Failure
from tests.unit.conversation_intelligence.test_service_config import manifest, write_config

TENANT = UUID("10000000-0000-4000-8000-000000000001")
IDENTIFIER = UUID("20000000-0000-4000-8000-000000000002")
REFERENCE = "ref:ai-hub/" + str(IDENTIFIER)
SECRET = "fictional-nonclassic-sentinel"  # noqa: S105 - synthetic
MASTER = base64.urlsafe_b64encode(b"n" * 32).decode()
MODEL = "gemini-3.8-flash"


def row(**changes: Any) -> Any:
    master = sealed.key_from(MASTER)
    assert master is not None
    values = {
        "id": IDENTIFIER,
        "tenant_id": TENANT,
        "purpose": "provider_key",
        "retired_at": None,
        "meta": {
            "provider": "gemini",
            "kind": "gemini",
            "base_url": BASES["gemini"],
            "tested": True,
            "models": [MODEL],
        },
        "sealed": envelope.seal(
            master, secret_id=IDENTIFIER, tenant_id=TENANT, environment="staging", value=SECRET
        ),
        "seal_key_id": master.key_id,
    }
    values.update(changes)
    return SimpleNamespace(**values)


class Database:
    def __init__(self, value: Any) -> None:
        self.value = value
        self.statements: list[Any] = []
        self.disposed = False

    def __enter__(self) -> Any:
        return self

    def __exit__(self, *args: Any) -> None:
        pass

    def connect(self) -> Any:
        return self

    def dispose(self) -> None:
        self.disposed = True

    def execute(self, statement: Any) -> Any:
        self.statements.append(statement)
        return SimpleNamespace(first=lambda: self.value)


def configured(tmp_path: Path) -> tuple[dict[str, Any], Namespace]:
    value = manifest(tmp_path)
    provider = {
        "mode": "provider_hub",
        "provider_id": "gemini",
        "credential_ref": REFERENCE,
        "master_key_file": str(tmp_path / "master"),
    }
    value["providers"] = [provider]
    path, _ = write_config(tmp_path, value)
    master = Path(provider["master_key_file"])
    master.write_text(MASTER)
    master.chmod(0o600)
    database = Path(value["database_url_file"])
    database.write_text("postgresql+psycopg://fictional@localhost/fictional")
    database.chmod(0o600)
    return provider, Namespace(
        service_config=path, database_url_file=database, token_file=None, infisical=None
    )


def set_binding(monkeypatch: pytest.MonkeyPatch, module: str) -> None:
    monkeypatch.setenv(
        workers.BINDING,
        json.dumps(
            {
                "reference": REFERENCE,
                "tenant": str(TENANT),
                "environment": "staging",
                "module": module,
                "config_sha256": "a" * 64,
                "database_file": "/fictional/db",
            }
        ),
    )


class Replaced(BaseException):
    pass


@pytest.mark.parametrize("module", list(workers.MODULES))
def test_each_real_entrypoint_launches_with_only_its_exact_hub_key(
    module: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _, arguments = configured(tmp_path)
    database = Database(row())
    monkeypatch.setattr(workers, "create_engine", lambda *args, **kwargs: database)
    for name in (
        "AC_DATABASE_URL",
        "AC_INTEGRATIONS_SEAL_KEY",
        "OPENAI_API_KEY",
        "INFISICAL_TOKEN",
    ):
        monkeypatch.setenv(name, "fictional-parent-only")
    captured: dict[str, Any] = {}

    def execute(executable: str, argv: list[str], environment: dict[str, str]) -> None:
        captured.update(
            executable=executable, argv=argv, environment=environment.copy(), actual=environment
        )
        raise Replaced

    monkeypatch.setattr(workers.os, "execvpe", execute)
    entry = importlib.import_module(module)
    # The AI replies runner also looks for Claude's saved key; here there is none.
    monkeypatch.setattr(
        claude_key,
        "create_engine",
        lambda *args, **kwargs: SimpleNamespace(connect=Database(None).connect),
    )
    with pytest.raises(Replaced):
        entry._reexec_inside_infisical(["--apply"], arguments)
    environment = captured["environment"]
    assert environment["GEMINI_API_KEY"] == SECRET
    assert set(environment) <= {
        "PATH",
        "HOME",
        "LANG",
        "PYTHONPATH",
        "PYTHONUNBUFFERED",
        "GEMINI_API_KEY",
        workers.BINDING,
    }
    assert MASTER not in json.dumps(environment)
    assert "master" not in environment[workers.BINDING]
    assert captured["argv"][1:] == ["-m", module, "--apply", entry.INNER]
    assert SECRET not in repr(captured["argv"]) + caplog.text
    assert captured["actual"] == {} and database.disposed
    assert len(database.statements) == 1
    monkeypatch.setenv(workers.BINDING, environment[workers.BINDING])
    monkeypatch.setenv("GEMINI_API_KEY", SECRET)
    workers.verify_child(arguments, module)
    arguments.service_config.write_text(arguments.service_config.read_text() + " ")
    with pytest.raises(Failure, match="worker_hub_binding_invalid"):
        workers.verify_child(arguments, module)


@pytest.mark.parametrize(
    "failure", ["missing", "untested", "destination", "master_mode", "wrong_environment", "exec"]
)
def test_launch_refuses_without_leaking_or_using_infisical(
    failure: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, arguments = configured(tmp_path)
    value = row()
    if failure == "missing":
        value = None
    elif failure == "untested":
        value.meta["tested"] = False
    elif failure == "destination":
        value.meta["base_url"] = "https://wrong.example/v1"
    elif failure == "master_mode":
        Path(provider["master_key_file"]).chmod(0o644)
    elif failure == "wrong_environment":
        master = sealed.key_from(MASTER)
        assert master is not None
        value.sealed = envelope.seal(
            master, secret_id=IDENTIFIER, tenant_id=TENANT, environment="production", value=SECRET
        )
    database = Database(value)
    monkeypatch.setattr(workers, "create_engine", lambda *args, **kwargs: database)
    environments = []

    def execute(*args: Any) -> None:
        environments.append(args[2])
        raise OSError(SECRET + MASTER)

    monkeypatch.setattr(workers.os, "execvpe", execute)
    with pytest.raises(Failure, match="^worker_hub_launch_unavailable$") as error:
        workers.launch(provider, arguments, ["--apply"], "ac_platform.call_data.runner", "--inner")
    assert SECRET not in str(error.value) and MASTER not in str(error.value)
    assert (len(environments) == 1) == (failure == "exec")
    assert all(environment == {} for environment in environments)
    assert database.disposed


@pytest.mark.parametrize(
    "module,feature",
    [
        (module, feature)
        for module, features in workers.MODULES.items()
        for feature in sorted(features)
    ],
)
def test_every_native_feature_admits_exact_model_and_refuses_replacement(
    module: str,
    feature: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    set_binding(monkeypatch, module)
    database = Database(row())
    workers.admit(database, feature, MODEL)
    params = database.statements[0].compile().params
    assert IDENTIFIER in params.values() and TENANT in params.values()
    with pytest.raises(Failure, match="worker_hub_connection_unavailable"):
        workers.admit(database, feature, "different-model")
    database.value = None  # old reference retired; no lookup of a newer row
    with pytest.raises(Failure, match="worker_hub_connection_unavailable"):
        workers.admit(database, feature, MODEL)
    assert len(database.statements) == 3


def test_legacy_path_never_reads_hub_database(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(workers.BINDING, raising=False)
    database = Database(None)
    workers.admit(database, "call_data.fast", MODEL)
    workers.dispatch("call_data.fast", MODEL)
    assert not database.statements
    assert workers.launch({}, Namespace(), [], "unused", "unused") is False


def test_bound_key_cannot_be_replaced_by_latest_saved_key(monkeypatch: pytest.MonkeyPatch) -> None:
    set_binding(monkeypatch, "ac_platform.call_data.runner")
    monkeypatch.setattr(runtime, "database", lambda: pytest.fail("no latest-row resolution"))
    assert runtime.saved_key("gemini", SECRET) == SECRET
    with pytest.raises(Failure, match="worker_hub_credential_missing"):
        runtime.saved_key("gemini", "")
    with pytest.raises(Failure, match="worker_hub_credential_missing"):
        runtime.saved_key("openai", SECRET)


def test_bound_dispatch_ignores_draft_routes_and_rechecks_before_http(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    set_binding(monkeypatch, "ac_platform.call_data.runner")
    current = workers.binding()
    assert current is not None
    database_file = tmp_path / "db"
    database_file.write_text("postgresql+psycopg://fictional@localhost/fictional")
    database_file.chmod(0o600)
    monkeypatch.setattr(workers, "binding", lambda: replace(current, database_file=database_file))
    database = Database(row())
    monkeypatch.setattr(runtime, "_engine", lambda url: database)
    monkeypatch.setenv("AC_AI_HUB_EXECUTION", "approved_feature_plans")
    expected = httpx.Response(200, json={"native": True})
    calls = []

    def native() -> httpx.Response:
        calls.append(True)
        return expected

    assert runtime.gemini_post("call_data.fast", MODEL, {}, native) is expected
    database.value = None
    with pytest.raises(Failure, match="worker_hub_connection_unavailable"):
        runtime.gemini_post("call_data.fast", MODEL, {}, native)
    assert calls == [True]


def test_direct_inner_or_conflicting_launcher_options_are_refused(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider, arguments = configured(tmp_path)
    monkeypatch.delenv(workers.BINDING, raising=False)
    with pytest.raises(Failure, match="worker_hub_binding_invalid"):
        workers.verify_child(arguments, "ac_platform.call_data.runner")
    arguments.token_file = tmp_path / "not-read"
    monkeypatch.setattr(workers, "create_engine", lambda *args, **kwargs: pytest.fail("no DB"))
    with pytest.raises(Failure, match="worker_hub_launch_unavailable"):
        workers.launch(provider, arguments, [], "ac_platform.call_data.runner", "--inner")


def test_binding_cannot_admit_a_different_feature(monkeypatch: pytest.MonkeyPatch) -> None:
    set_binding(monkeypatch, "ac_platform.call_data.runner")
    with pytest.raises(Failure, match="worker_hub_feature_mismatch"):
        workers.admit(Database(row()), "partner_quote_facts", MODEL)
    monkeypatch.setenv(workers.BINDING, '{"unexpected":"fictional"}')
    with pytest.raises(Failure, match="worker_hub_binding_invalid"):
        workers.binding()


@pytest.mark.parametrize("encoding", ["literal", "unicode", "header"])
@pytest.mark.parametrize(
    "feature",
    [
        "call_data.fast",
        "call_data.deep",
        "lead_desk_ai",
        "pointer_review",
        "brain4_shadow",
        "partner_quote_facts",
        "one_pass.analysis",
    ],
)
def test_native_clients_refuse_reflected_hub_keys_before_returning_to_features(
    feature: str,
    encoding: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    module = next(module for module, features in workers.MODULES.items() if feature in features)
    set_binding(monkeypatch, module)
    monkeypatch.setenv("GEMINI_API_KEY", SECRET)
    monkeypatch.setattr(
        workers, "read_private_file", lambda *args, **kwargs: b"postgresql://fictional"
    )
    monkeypatch.setattr(runtime, "_engine", lambda url: Database(row()))
    dispatches = []
    actual_dispatch = workers.dispatch

    def dispatch(name: str, model: str) -> None:
        dispatches.append(name)
        actual_dispatch(name, model)

    monkeypatch.setattr(workers, "dispatch", dispatch)
    value = SECRET if encoding != "header" else "{}"
    raw = json.dumps({"candidates": [{"content": {"parts": [{"text": value}]}}]}).encode()
    if encoding == "unicode":
        raw = raw.replace(
            SECRET.encode(), "".join(f"\\u{ord(char):04x}" for char in SECRET).encode()
        )
    headers = {"x-request-id": SECRET} if encoding == "header" else {}
    response = httpx.Response(200, content=raw, headers=headers)
    calls = []

    def post(*args: Any, **kwargs: Any) -> httpx.Response:
        calls.append(True)
        assert kwargs["headers"]["x-goog-api-key"] == SECRET
        assert SECRET not in json.dumps(kwargs["json"])
        return response

    monkeypatch.setattr(httpx, "post", post)
    with pytest.raises(Failure, match="^provider_response_invalid$") as error:
        if feature.startswith("call_data.") or feature == "lead_desk_ai":
            from ac_platform.call_data.provider import Gemini

            Gemini(SECRET).for_feature(feature).generate_json(
                model=MODEL, system="fictional", user="input", schema={}
            )
        elif feature in {"pointer_review", "brain4_shadow"}:
            from ac_platform.conversation_intelligence.pointer_review_cli import _call_gemini

            _call_gemini({}, feature=feature)
        elif feature == "partner_quote_facts":
            from ac_platform.partner_events.cli import _call_gemini_for

            _call_gemini_for(MODEL)({})
        else:
            from ac_platform.one_pass.gemini import GoogleGemini

            GoogleGemini(SECRET, client=SimpleNamespace(post=post))._post(MODEL, {}, "standard")
    assert calls == [True]
    assert dispatches == [feature]
    assert SECRET not in str(error.value) + caplog.text


def test_one_pass_refuses_retired_connection_before_uploading_audio(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from ac_platform.one_pass import gemini
    from ac_platform.one_pass.gemini import GoogleGemini, Request

    monkeypatch.setattr(gemini, "INLINE_AUDIO_BYTES", 1)
    set_binding(monkeypatch, "ac_platform.one_pass.runner")
    monkeypatch.setattr(
        workers, "read_private_file", lambda *args, **kwargs: b"postgresql://fictional"
    )
    monkeypatch.setattr(runtime, "_engine", lambda url: Database(None))
    client = GoogleGemini(SECRET)
    monkeypatch.setattr(
        client, "_upload", lambda *args: pytest.fail("no audio leaves before admission")
    )
    with pytest.raises(Failure, match="worker_hub_connection_unavailable"):
        client.generate(
            model=MODEL,
            request=Request("fictional", "input", {}, 10, audio=b"fictional"),
            tier="standard",
        )
