"""What the MCP server says about itself, and what a connected app is and isn't sent."""

from __future__ import annotations

import base64
import json
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from ac_platform.integrations import (
    manager_tools,
    mcp_http,
    mcp_icon,
    mcp_shape,
    recordings_api,
    scopes,
    tiers,
    workspace_setup,
)
from ac_platform.integrations.api_http import Caller, Reader
from ac_platform.integrations.keys import KeyContext
from ac_platform.lead_desk.contracts import LeadDetail, LeadEventView, LeadPage, LeadRow, TaskView

ORIGIN = "https://mcp.example.test"
WRITE = frozenset({"calls:read", "leads:read", "leads:write", "leads:notes", "leads:tasks"})


def _reader(
    given: frozenset[str] = WRITE,
    *,
    role: str = "owner",
    prefix: str = "app fixture",
    reach: Any = "person",
) -> Reader:
    key = KeyContext(uuid4(), uuid4(), given, prefix, uuid4())
    return Reader(
        AsyncMock(),
        Caller(key, reach, role),
        "https://sales.example.test",
        "test",
        platform=tiers.platform_from({"advertise_writes": True}),
        resource=ORIGIN,
    )


async def _ask(reader: Reader, method: str, **params: Any) -> dict[str, Any]:
    answer = await mcp_http.handle(
        reader, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    )
    assert answer is not None
    result: dict[str, Any] = answer["result"]
    return result


@pytest.mark.asyncio
async def test_the_server_says_its_name_and_shows_its_picture() -> None:
    server = (await _ask(_reader(), "initialize", protocolVersion="2025-11-25"))["serverInfo"]
    # The id of the server stays: apps already connected know it by that.
    assert server["name"] == "sales-xray" and server["title"] == "Sales XRay"
    assert server["version"] == "1.1.0" and server["websiteUrl"] == "https://salesxray.in"
    first, large, drawn = server["icons"]
    kind, _, data = first["src"].partition(",")
    assert kind == "data:image/png;base64" and first["sizes"] == ["96x96"]
    picture = base64.b64decode(data, validate=True)
    assert picture.startswith(b"\x89PNG") and len(picture) < 10_000
    assert int.from_bytes(picture[16:20]) == int.from_bytes(picture[20:24]) == 96
    assert large["src"] == f"{ORIGIN}/icons/icon-512.png"
    assert drawn["src"] == f"{ORIGIN}/icon.svg"
    assert len(json.dumps(server)) < 16_000
    # A server on this computer names no address of its own.
    assert len(mcp_icon.icons("http://127.0.0.1:8000")) == len(mcp_icon.icons(None)) == 1


def test_an_app_is_never_shown_a_tool_that_would_always_refuse_it() -> None:
    everything = frozenset(
        {*WRITE, *scopes.MANAGER_SCOPES, "leads:stage", "team:manage", "leads:archive"}
    )
    names = {tool["name"] for tool in mcp_http.tools_for(_reader(everything))}
    for name in (
        "invite_member",
        "resend_invite",
        "revoke_invite",
        "set_member_role",
        "remove_member",
        "shelve_leads",
        "reassign_leads",
        *recordings_api.NAMES,
    ):
        assert name not in names
    assert {"get_workspace", "assign_lead", "update_leads", "update_lead"} <= names
    # A salesperson's app isn't shown what only owners and admins may do.
    seller = {tool["name"] for tool in mcp_http.tools_for(_reader(everything, role="member"))}
    assert not seller & {*manager_tools.NAMES, "assign_lead", "update_leads", "update_lead"}
    assert {"add_note", "add_task", "move_stage", "get_lead"} <= seller
    # Nor the reads of the whole team; a manager's app keeps those a manager may read.
    team = {
        "list_team",
        "get_workspace",
        "list_invites",
        "list_duplicates",
        "get_duplicate",
        "team_coaching",
        "ask_dipak_team_missions",
    }
    everything |= {"team:read", "reports:read", "coaching:read"}
    listed = {
        role: {tool["name"] for tool in mcp_http.tools_for(_reader(everything, role=role))}
        for role in ("owner", "admin", "member")
    }
    assert team <= listed["owner"] and team <= listed["admin"]
    assert not team & listed["member"]
    key = _reader(everything, role="member", prefix="sxk_test_1", reach="organisation")
    assert team <= {tool["name"] for tool in mcp_http.tools_for(key)}


def test_every_tool_an_app_sees_has_its_three_labels_and_a_plain_description() -> None:
    everything = frozenset({*WRITE, *scopes.MANAGER_SCOPES, scopes.WORKSPACE_SETUP})
    for tool in mcp_http.tools_for(_reader(everything)):
        hints = tool["annotations"]
        for hint in ("readOnlyHint", "destructiveHint", "openWorldHint"):
            assert isinstance(hints[hint], bool), (tool["name"], hint)
        assert not (hints["readOnlyHint"] and hints["destructiveHint"])
        assert 20 < len(tool["description"]) < 1024, tool["name"]
        if not hints["readOnlyHint"] and not hints["destructiveHint"]:
            assert tool["name"] in {"add_note", "add_task"}


def test_setup_asks_for_no_tax_number() -> None:
    tools = {tool["name"]: tool for tool in workspace_setup.TOOLS}
    asked = tools["setup_workspace"]["inputSchema"]["properties"]
    assert "gstin" not in asked and {"name", "address", "undo_request_id"} <= set(asked)
    answer = mcp_shape.for_app("get_setup", {"profile": {"name": "A", "gstin": "x"}}, frozenset())
    assert answer == {"profile": {"name": "A"}}


def test_whoami_tells_an_app_who_and_where_without_the_key() -> None:
    answer = {
        "organisation": {"id": "o", "name": "Fictional Homes"},
        "key": {"prefix": "app sxc_1", "scopes": ["leads:read"]},
        "environment": "production",
        "reach": "person",
        "person": {"id": "p", "name": "Asha"},
        "workspace": {
            "id": "o",
            "kind": "organisation",
            "name": "Fictional Homes",
            "role": "owner",
        },
    }
    assert mcp_shape.for_app("whoami", answer, frozenset()) == {
        "person": {"id": "p", "name": "Asha"},
        "workspace": {"kind": "organisation", "name": "Fictional Homes", "role": "owner"},
        "scopes": ["leads:read"],
    }


def test_a_calls_facts_come_without_how_they_were_made() -> None:
    fact = {
        "object_id": "o",
        "type": "budget",
        "label": "Budget",
        "display": "1.3 crore",
        "confidence": 0.9,
        "status": "found",
        "ai_read": True,
        "evidence": [
            {"quote": "Around 1.3 crore", "role": "customer", "speaker": "S1", "segment_id": "s"}
        ],
        "call": {"recording_id": "r"},
        "source": {"pipeline": "fast"},
        "prospect_field": "budget",
    }
    kept = {
        "type": "budget",
        "label": "Budget",
        "display": "1.3 crore",
        "confidence": 0.9,
        "status": "found",
        "evidence": [{"quote": "Around 1.3 crore", "role": "customer"}],
    }
    read = {
        "schema": "prospect-facts/1",
        "subject": {"kind": "call", "id": "c"},
        "taxonomy_version": "1",
        "pipelines": {"fast": {"state": "done"}, "deep": {"state": "running"}},
        "facts": [fact],
    }
    assert mcp_shape.for_app("call_facts", read, frozenset()) == {
        "subject": {"kind": "call", "id": "c"},
        "facts": [kept],
        "more_facts_coming": True,
    }
    call = {"id": "c", "title": "Visit", "facts": [fact]}
    assert mcp_shape.for_app("get_call", call, frozenset()) == {**call, "facts": [kept]}
    # Without the permission to read facts, a call says none were given.
    assert mcp_shape.for_app("get_call", {"id": "c", "facts": None}, frozenset())["facts"] is None


def test_coaching_and_reports_come_without_our_own_bookkeeping() -> None:
    proof = {"quote": "Around 1.3 crore", "start_ms": 0}
    mark = {"segment_id": "s1", "source_sha256": "f", "recording_id": "r"}
    coaching = {
        "person_id": "p",
        "tenant_id": "t",
        "entitlement_policy": "made-up",
        "state": "ready",
        "evidence": [{**proof, **mark, "submission_id": "c"}],
    }
    for name in ("my_coaching", "call_coaching", "team_coaching"):
        assert mcp_shape.for_app(name, coaching, frozenset()) == {
            "person_id": "p",
            "state": "ready",
            "evidence": [{**proof, "submission_id": "c"}],
        }
    report = {
        "official_score": False,
        "review_status": "made-up",
        "report": {"dimensions": [{"dimension_id": "d", "citations": ["x"], "evidence": [proof]}]},
    }
    assert mcp_shape.for_app("get_report", report, frozenset()) == {
        "official_score": False,
        "report": {"dimensions": [{"dimension_id": "d", "evidence": [proof]}]},
    }
    setup = {"workspace": {"id": "o", "name": "A"}, "profile": {"tenant_id": "o", "name": "A"}}
    assert mcp_shape.for_app("get_setup", setup, frozenset()) == {
        "workspace": {"name": "A"},
        "profile": {"name": "A"},
    }


def test_one_message_holds_the_250_leads_the_tool_offers() -> None:
    row = {
        "name": "\u0906\u0936\u093e \u0915\u0941\u0932\u0915\u0930\u094d\u0923\u0940",
        "phone": "9000000000",
        "email": "made.up.person@example.test",
        "city": "Pimpri-Chinchwad",
        "other": {
            "Budget": "85 L to 1.1 Cr",
            "Remarks": "Two parking places, high floor",
            "Asked for": "3 BHK, ready by March, near the metro station",
        },
    }
    assert 64 * 1024 < len(json.dumps({"leads": [row] * 250})) < mcp_http.MAX_BODY
    leads = mcp_http._BY_NAME["import_leads"]["inputSchema"]["properties"]["leads"]
    assert leads["maxItems"] == 250


def test_text_that_cannot_be_kept_is_found_wherever_it_stands() -> None:
    for wrong in ("a\x00b", {"\x00": 1}, {"leads": [{"other": {"Budget": "\x00"}}]}):
        assert mcp_http._storable(wrong) is False
    for right in ("\U0001f600 \u092d\u093e\u0935", {"leads": [{"name": "Asha\n", "n": 1.5}]}, None):
        assert mcp_http._storable(right) is True


def test_a_lead_keeps_what_the_tools_take_and_drops_what_only_a_page_needs() -> None:
    detail = {
        "schema": "lead-desk/1",
        "lead": {"lead_id": "l", "revision": 3, "owner_photo_url": "/p", "sla": {}, "name": "A"},
        "phone": "+910000000000",
        "tasks": [{"task_id": "t", "revision": 1, "created_by_photo_url": "/q"}],
        "events": [{"kind": "note", "note": "Hello", "event_id": "e", "actor_photo_url": "/r"}],
        "attribution": {"utm_source": "expo", "gclid": "x"},
        "moves": [{"stage": "won"}],
        "reps": [{"person_id": "p"}],
        "outreach": {},
        "takes_price": True,
    }
    kept = {
        "lead": {"lead_id": "l", "revision": 3, "name": "A"},
        "phone": "+910000000000",
        "tasks": [{"task_id": "t", "revision": 1}],
        "events": [{"kind": "note", "note": "Hello"}],
        "attribution": {"utm_source": "expo"},
    }
    assert mcp_shape.for_app("get_lead", detail, frozenset({"leads:read"})) == kept
    assert mcp_shape.for_app("get_lead", detail, frozenset({"leads:stage"})) == {
        **kept,
        "moves": [{"stage": "won"}],
    }


def test_every_name_left_out_is_one_an_answer_has() -> None:
    """A field renamed in the desk must be renamed here too, or it would be sent again."""
    has = {
        field.alias or name
        for model in (LeadDetail, LeadRow, LeadPage, LeadEventView, TaskView)
        for name, field in model.model_fields.items()
    }
    has |= {"computed_at", "gclid", "fbclid", "fbc", "fbp", "gstin", "tenant_id"}
    assert has >= mcp_shape._ANYWHERE | mcp_shape._PAGE | mcp_shape._LEAD | mcp_shape._EVENT


@pytest.mark.asyncio
async def test_an_api_key_is_answered_as_before(monkeypatch: pytest.MonkeyPatch) -> None:
    full = {"organisation": {"id": "o"}, "key": {"prefix": "sxk_test_1", "scopes": []}}

    async def me(self: Reader) -> dict[str, Any]:
        return full

    monkeypatch.setattr(Reader, "me", me)
    key = _reader(prefix="sxk_test_1", reach="organisation")
    result = await _ask(key, "tools/call", name="whoami", arguments={})
    assert result["structuredContent"] == full
    app = await _ask(_reader(), "tools/call", name="whoami", arguments={})
    assert app["structuredContent"] == {"scopes": []}
