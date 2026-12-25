"""Claude's key: opened by the runner's parent, for its one child, from Admin's saved keys."""

from __future__ import annotations

import asyncio
import base64
from argparse import Namespace
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest

from ac_platform.call_data.provider import ProviderFailure
from ac_platform.integrations import sealed
from ac_platform.lead_desk.ai_replies import claude, claude_key, cli, companies
from ac_platform.provider_hub import envelope, workers
from ac_platform.provider_hub.adapters import BASES
from tests.unit.conversation_intelligence.test_service_config import manifest, write_config
from tests.unit.provider_hub import test_workers

MASTER = base64.urlsafe_b64encode(b"c" * 32).decode()
VALUE = "fictional-claude-sentinel"


def row(tenant: UUID, environment: str, **meta: Any) -> Any:
    master = sealed.key_from(MASTER)
    assert master is not None
    identifier = uuid4()
    return SimpleNamespace(
        id=identifier,
        tenant_id=tenant,
        purpose="provider_key",
        meta={
            "provider": "anthropic",
            "kind": "anthropic",
            "base_url": BASES["anthropic"],
            "tested": True,
            **meta,
        },
        sealed=envelope.seal(
            master, secret_id=identifier, tenant_id=tenant, environment=environment, value=VALUE
        ),
        seal_key_id=master.key_id,
    )


class Database:
    def __init__(self, *rows: Any) -> None:
        self.rows = list(rows)

    def __enter__(self) -> Any:
        return self

    def __exit__(self, *args: Any) -> None:
        pass

    def connect(self) -> Any:
        return self

    def dispose(self) -> None:
        pass

    def execute(self, statement: Any) -> Any:
        return SimpleNamespace(all=lambda: self.rows)


@pytest.fixture
def parent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))
    value = manifest(tmp_path)
    path, _ = write_config(tmp_path, value)
    database = Path(value["database_url_file"])
    database.write_text("postgresql+psycopg://fictional@localhost/fictional")
    database.chmod(0o600)
    found = Database()
    monkeypatch.setattr(claude_key, "create_engine", lambda *args, **kwargs: found)
    monkeypatch.delenv(sealed.ENV, raising=False)
    return SimpleNamespace(
        arguments=Namespace(
            service_config=path, database_url_file=database, token_file=None, infisical=None
        ),
        tenant=UUID(str(value["operations_tenant_id"])),
        environment=value["environment"],
        found=found,
    )


def test_a_key_saved_in_admin_reaches_the_child(
    parent: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    key = row(parent.tenant, parent.environment)
    parent.found.rows = [key]
    seen = {claude_key.SEEN: f"{parent.tenant}:{key.id}"}
    # Without the platform key the parent can't open it: Google goes on alone.
    assert claude_key.for_child(parent.arguments) == seen
    monkeypatch.setenv(sealed.ENV, MASTER)
    assert claude_key.for_child(parent.arguments) == {
        **seen,
        "ANTHROPIC_API_KEY": VALUE,
        "ANTHROPIC_WORKSPACE_ID": "",
    }
    # And it is really handed over, without the platform key.
    captured: dict[str, Any] = {}

    def execute(executable: str, argv: list[str], environment: dict[str, str]) -> None:
        captured.update(argv=argv, environment=dict(environment))
        raise SystemExit

    monkeypatch.setattr(cli.os, "execvpe", execute)
    token = Path(parent.arguments.service_config).parent / "token"
    token.write_text("fictional-token")
    parent.arguments.token_file, parent.arguments.infisical = token, Path("/fictional/infisical")
    launcher = {
        "project_ref": "p",
        "environment_ref": "e",
        "secret_path_ref": "/s",
        "executable": "/fictional/infisical",
    }
    monkeypatch.setattr(cli, "_provider_config", lambda config: launcher)
    with pytest.raises(SystemExit):
        cli._reexec_inside_infisical(["--apply"], parent.arguments)
    assert captured["environment"]["ANTHROPIC_API_KEY"] == VALUE
    assert sealed.ENV not in captured["environment"] and VALUE not in repr(captured["argv"])


@pytest.mark.parametrize(
    "meta",
    [
        {"provider": "openai"},
        {"tested": False},
        {"base_url": "https://elsewhere.example/v1"},
        {"kind": "openai_compatible"},
    ],
)
def test_only_a_tested_key_at_anthropics_own_address(
    meta: dict[str, Any], parent: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(sealed.ENV, MASTER)
    parent.found.rows = [row(parent.tenant, parent.environment, **meta)]
    assert claude_key.for_child(parent.arguments) == {claude_key.SEEN: f"{parent.tenant}:"}


def test_no_key_is_opened_while_the_page_does_not_name_the_company(
    parent: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(sealed.ENV, MASTER)
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini",))
    parent.found.rows = [row(parent.tenant, parent.environment)]
    assert claude_key.for_child(parent.arguments) == {}


def test_with_the_launchers_own_key_file_no_step_on_the_server_is_needed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))
    monkeypatch.delenv(sealed.ENV, raising=False)
    _, arguments = test_workers.configured(tmp_path)
    Path(arguments.service_config).parent.joinpath("master").write_text(MASTER)
    google, mine = test_workers.row(), row(test_workers.TENANT, "staging")
    google.sealed = envelope.seal(
        sealed.key_from(MASTER),  # type: ignore[arg-type]
        secret_id=google.id,
        tenant_id=test_workers.TENANT,
        environment="staging",
        value="fictional-google-sentinel",
    )
    google.seal_key_id = mine.seal_key_id
    monkeypatch.setattr(claude_key, "create_engine", lambda *a, **k: Database(mine, google))
    monkeypatch.setattr(workers, "create_engine", lambda *a, **k: test_workers.Database(google))
    captured: dict[str, str] = {}

    def execute(executable: str, argv: list[str], environment: dict[str, str]) -> None:
        captured.update(environment)
        raise SystemExit

    monkeypatch.setattr(workers.os, "execvpe", execute)
    with pytest.raises(SystemExit):
        cli._reexec_inside_infisical(["--apply"], arguments)
    assert captured["ANTHROPIC_API_KEY"] == VALUE
    assert captured["GEMINI_API_KEY"] == "fictional-google-sentinel"
    assert MASTER not in repr(captured)


def test_trouble_never_stops_google(parent: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("no database")

    monkeypatch.setattr(claude_key, "create_engine", broken)
    assert claude_key.for_child(parent.arguments) == {}


def test_a_new_or_retired_key_ends_the_child(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(companies, "ON_THE_PRIVACY_PAGE", ("gemini", "anthropic"))
    tenant = uuid4()
    old, new = row(tenant, "staging"), row(tenant, "staging")

    class Session:
        def __init__(self, *rows: Any) -> None:
            self.rows = list(rows)

        async def execute(self, statement: Any) -> Any:
            return SimpleNamespace(all=lambda: self.rows)

    def changed(*rows: Any) -> bool:
        return asyncio.run(claude_key.changed(Session(*rows)))  # type: ignore[arg-type]

    monkeypatch.delenv(claude_key.SEEN, raising=False)
    assert not changed(new)  # an older start: it never knew
    monkeypatch.setenv(claude_key.SEEN, f"{tenant}:{old.id}")
    assert not changed(old)
    assert changed(new, old) and changed()
    monkeypatch.setenv(claude_key.SEEN, f"{tenant}:")
    assert not changed() and changed(new)


@pytest.mark.parametrize(
    ("workspace", "sent"),
    [("wrkspc_fictional\n", "wrkspc_fictional"), ("", None), ("two words", None)],
)
def test_an_organisations_key_names_its_workspace(
    workspace: str, sent: str | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked: list[dict[str, str]] = []

    def post(url: str, *, headers: dict[str, str], **rest: Any) -> Any:
        asked.append(headers)
        return SimpleNamespace(status_code=400)

    monkeypatch.setattr(claude.httpx, "post", post)
    monkeypatch.setenv(claude.KEY, VALUE)
    monkeypatch.setenv(claude.WORKSPACE, workspace)
    # The environment's key goes with the environment's workspace; another key does not.
    for client in (claude.Claude(), claude.Claude("sk-fictional-other")):
        with pytest.raises(ProviderFailure, match="provider_http_400"):
            client.generate_json(model="m", system="s", user="u", schema={}, thinking="low")
    assert asked[0].get("anthropic-workspace-id") == sent
    assert "anthropic-workspace-id" not in asked[1]
