from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from ac_platform.integrations import mcp_http, scopes, tiers, workspace_setup
from ac_platform.integrations.api_http import Caller, Reader
from ac_platform.integrations.keys import KeyContext


def _reader(
    *,
    role: str | None = "owner",
    granted: bool = True,
    advertised: bool = True,
    personal: bool = False,
) -> Reader:
    platform = tiers.platform_from({"advertise_writes": advertised})
    scopes_given = {"leads:read", "leads:write"}
    if granted:
        scopes_given.add(scopes.WORKSPACE_SETUP)
    key = KeyContext(uuid4(), uuid4(), frozenset(scopes_given), "app fixture", uuid4())
    return Reader(
        AsyncMock(),
        Caller(key, "person", role, personal),
        "https://sales.example.test",
        "test",
        platform=platform,
    )


async def _call(reader: Reader, tool: str, **arguments: Any) -> dict[str, Any]:
    answer = await mcp_http.handle(
        reader,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool, "arguments": arguments},
        },
    )
    assert answer is not None
    return answer["result"]


@pytest.mark.parametrize("advertised", [False, True])
def test_setup_scope_adds_only_the_two_tools(advertised: bool) -> None:
    existing = mcp_http.tools_for(_reader(granted=False, advertised=advertised))
    allowed = mcp_http.tools_for(_reader(advertised=advertised))
    assert existing == [tool for tool in allowed if tool["name"] not in workspace_setup.NAMES]
    setup = {tool["name"]: tool for tool in allowed if tool["name"] in workspace_setup.NAMES}
    assert set(setup) == {"get_setup", "setup_workspace"}
    for tool in setup.values():
        assert tool["annotations"]["title"] == tool["title"]
    assert setup["get_setup"]["annotations"]["readOnlyHint"]
    assert setup["setup_workspace"]["annotations"]["idempotentHint"]
    if advertised:
        assert setup["setup_workspace"]["securitySchemes"] == [
            {"type": "oauth2", "scopes": [scopes.WORKSPACE_SETUP]}
        ]
    demoted = mcp_http.tools_for(_reader(role="member", advertised=advertised))
    assert demoted == [t for t in existing if t["name"] not in mcp_http._TEAM_READS]


@pytest.mark.asyncio
async def test_get_setup_personal_answer_and_live_role_refusal() -> None:
    personal = _reader(role=None, personal=True, granted=False)
    result = (await _call(personal, "get_setup"))["structuredContent"]
    assert result["workspace"]["kind"] == "personal" and not result["can_import_leads"]
    assert "Create an organisation" in result["next_step"] and "reconnect" in result["next_step"]
    assert "profile" not in result

    seller = _reader(role="member")
    for name in workspace_setup.NAMES:
        result = await _call(seller, name)
        assert result["isError"] and "owners and admins" in result["content"][0]["text"]


@pytest.mark.asyncio
async def test_setup_prompts_for_scope_and_validates_partial_inputs() -> None:
    ungranted = await _call(_reader(granted=False), "get_setup")
    assert ungranted["isError"]
    assert 'scope="workspace:setup"' in ungranted["_meta"]["mcp/www_authenticate"][0]

    for data in (
        {"tenant_id": str(uuid4()), "name": "Company"},
        {"first_call_minutes": 61},
        {"first_call_minutes": "60"},
        {"logo_url": "https://brand.example.test/logo.png"},
        {"lead_sources": ["   "]},
        {"undo_request_id": "older-change", "name": "Company"},
        {},
    ):
        result = await _call(_reader(), "setup_workspace", request_id="setup-test", **data)
        assert result["isError"] and "422" in result["content"][0]["text"]


def test_setup_scope_is_for_connected_apps_and_follows_stored_lead_write_tiers() -> None:
    assert scopes.validate([scopes.WORKSPACE_SETUP], app=True) == [scopes.WORKSPACE_SETUP]
    with pytest.raises(scopes.ScopeError):
        scopes.validate([scopes.WORKSPACE_SETUP])
    platform = tiers.platform_from(
        {"tiers": {"trial": {"scopes": ["leads:write"]}, "enterprise": {"scopes": ["leads:read"]}}}
    )
    assert all(
        tier.allows(scopes.WORKSPACE_SETUP) == tier.allows("leads:write")
        for tier in platform.tiers.values()
    )
