"""ac-admin's and sx's admin action commands and ac-admin's generated MCP tools, against a
recording fake transport (no network)."""

from __future__ import annotations

import base64
import importlib.util
import io
import json
import urllib.request
from pathlib import Path
from typing import Any

from ac_platform.admin_actions import REGISTRY
from ac_platform.admin_actions.core import Caller
from ac_platform.admin_actions.runner import catalog

ROOT = Path(__file__).resolve().parents[3]


def _load(name: str, path: str) -> Any:
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


acadmin: Any = _load("ac_admin_actions_cli", "apps/admin-web/public/tools/ac-admin.py")
sx: Any = _load("sx_admin_actions_cli", "apps/sales-xray-web/public/developers/sx.py")
STAFF_KEY = "ac_dev_" + "k" * 43
ORG_KEY = "sxk_test_" + "k" * 40


class Fake:
    """Answers the catalog from the real registry and records every request."""

    def __init__(self, tier: str = "superadmin") -> None:
        self.sent: list[tuple[str, str, dict[str, Any] | None, dict[str, str]]] = []
        self.tier = tier

    def __call__(self, request: urllib.request.Request) -> tuple[int, bytes]:
        body = json.loads(request.data) if request.data else None
        headers = {k.lower(): v for k, v in request.header_items()}
        self.sent.append((request.get_method(), request.full_url, body, headers))
        if request.get_method() == "GET":
            from uuid import uuid4

            rows = catalog(
                Caller(
                    person_id=uuid4(),
                    tier=self.tier,
                    channel="api",  # type: ignore[arg-type]
                    tenant_id=uuid4(),
                    scopes=frozenset({"team:read", "team:manage", "org:manage"}),
                )
            )
            return 200, json.dumps({"tier": self.tier, "may_write": True, "actions": rows}).encode()
        if request.full_url.endswith("people.view_as") and self.tier != "superadmin":
            return 404, json.dumps({"error": {"code": "unknown_action", "message": "no"}}).encode()
        return 200, json.dumps({"action": "x", "dry_run": not body["apply"]}).encode()


def test_acadmin_lists_and_runs_actions_dry_by_default(tmp_path):
    fake, out = Fake(), io.StringIO()
    env = {"AC_ADMIN_KEY": STAFF_KEY, "AC_ADMIN_BASE": "https://admin.example.test"}
    assert acadmin.main(["action", "list"], env, fake, stdout=out) == 0
    names = {row["name"] for row in json.loads(out.getvalue())["actions"]}
    assert "people.view_as" in names and "org.set_logo" in names
    logo = tmp_path / "logo.png"
    logo.write_bytes(b"\x89PNG fake")
    code = acadmin.main(
        ["action", "run", "org.set_logo", '{"tenant_id": "t"}', "--file", f"image_base64={logo}"],
        env,
        fake,
        stdout=io.StringIO(),
    )
    assert code == 0
    method, url, body, headers = fake.sent[-1]
    assert (method, url) == ("POST", "https://admin.example.test/v1/platform/actions/org.set_logo")
    assert body["apply"] is False and body["input"]["content_type"] == "image/png"
    assert base64.b64decode(body["input"]["image_base64"]) == b"\x89PNG fake"
    assert headers["x-admin-channel"] == "cli"
    acadmin.main(
        [
            "action",
            "run",
            "people.set_role",
            "--set",
            "role=admin",
            "--apply",
            "--reason",
            "owner asked",
        ],
        env,
        fake,
        stdout=io.StringIO(),
    )
    _, _, body, _ = fake.sent[-1]
    assert body["apply"] is True and body["request_id"] and body["input"] == {"role": "admin"}


def test_acadmin_mcp_offers_one_tool_per_action():
    fake = Fake()
    client = acadmin.Client(STAFF_KEY, "https://admin.example.test", fake)
    listed = acadmin.handle(client, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    tools = {tool["name"]: tool for tool in listed["result"]["tools"]}
    assert "sx_people__set_role" in tools and "list_settings" in tools
    assert len([n for n in tools if n.startswith("sx_")]) == len(REGISTRY)
    assert "apply" in tools["sx_people__set_role"]["inputSchema"]["properties"]
    assert tools["sx_people__view_as"]["annotations"]["readOnlyHint"] is True
    called = acadmin.handle(
        client,
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "sx_people__set_role",
                "arguments": {"tenant_id": "t", "person_id": "p", "role": "admin", "reason": "x"},
            },
        },
    )
    assert "isError" not in called["result"]
    _, url, body, headers = fake.sent[-1]
    assert url.endswith("/v1/platform/actions/people.set_role")
    assert body["input"] == {"tenant_id": "t", "person_id": "p", "role": "admin"}
    assert body["apply"] is False and headers["x-admin-channel"] == "mcp"


def test_acadmin_shows_the_refusal_code():
    fake = Fake(tier="operator")
    client = acadmin.Client(STAFF_KEY, "https://admin.example.test", fake)
    answer = acadmin.handle(
        client,
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "sx_people__view_as", "arguments": {"person_id": "p"}},
        },
    )
    assert answer["result"]["isError"] is True
    assert "unknown_action" in answer["result"]["content"][0]["text"]


def test_sx_admin_runs_for_the_keys_own_organisation(capsys):
    fake = Fake(tier="org_admin")
    env = {"SX_API_KEY": ORG_KEY, "SX_API_BASE": "https://api.example.test/v1/api"}
    assert sx.main(["admin", "list"], env, fake) == 0
    listed = json.loads(capsys.readouterr().out)
    assert {"name", "title", "writes", "org_scope"} == set(listed[0])
    assert (
        sx.main(
            [
                "admin",
                "run",
                "org.rename",
                "--set",
                "name=New Name",
                "--apply",
                "--reason",
                "rebrand",
            ],
            env,
            fake,
        )
        == 0
    )
    method, url, body, headers = fake.sent[-1]
    assert (method, url) == ("POST", "https://api.example.test/v1/api/admin/actions/org.rename")
    assert body["input"] == {"name": "New Name"} and body["apply"] is True
    assert headers["x-admin-channel"] == "cli"
