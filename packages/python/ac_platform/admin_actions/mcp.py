"""The organisation-level admin actions as Sales X-Ray MCP tools (``admin_<area>_<verb>``), for
an organisation's own key held by an owner or admin. Generated from the one definition, so a
new action is a new tool with no code here. Superadmin tools are never listed here: they live
in ``ac-admin mcp`` (a staff key), which builds its tools from /v1/platform/actions."""

from __future__ import annotations

from typing import Any

import ac_platform.admin_actions  # noqa: F401  (registers every action)
from ac_platform.admin_actions.core import REGISTRY, Action

RUN_PROPERTIES: dict[str, Any] = {
    "apply": {
        "type": "boolean",
        "default": False,
        "description": "false (default) = dry run showing before/after; true = make the change.",
    },
    "reason": {"type": "string", "maxLength": 200, "description": "Why (needed to change)."},
    "request_id": {
        "type": "string",
        "maxLength": 100,
        "description": "Any unique text; the same one again replays and changes nothing.",
    },
}


def tool_name(name: str) -> str:
    return "admin_" + name.removeprefix("admin.").replace(".", "_")


def _tool(item: Action) -> dict[str, Any]:
    schema = item.input.model_json_schema()
    properties = dict(schema.get("properties", {}))
    properties.pop("tenant_id", None)  # an organisation's key is its own organisation
    if item.writes:
        properties.update(RUN_PROPERTIES)
    shape: dict[str, Any] = {
        "type": "object",
        "properties": properties,
        "additionalProperties": False,
    }
    required = [r for r in schema.get("required", []) if r != "tenant_id"]
    if required:
        shape["required"] = required
    if "$defs" in schema:
        shape["$defs"] = schema["$defs"]
    words = item.title + ". " + (item.notes + " " if item.notes else "")
    if item.writes:
        words += "A dry run unless apply is true; reason and request_id are needed to change."
    return {
        "name": tool_name(item.name),
        "title": item.title,
        "description": words.strip(),
        "inputSchema": shape,
        "annotations": {
            "readOnlyHint": not item.writes,
            "destructiveHint": item.destructive,
            "idempotentHint": True,
            "openWorldHint": False,
        },
        # The listing's scope; admin.undo needs any admin scope.
        "scope": "team:manage" if item.org_scope == "*" else item.org_scope,
    }


TOOLS: tuple[dict[str, Any], ...] = tuple(
    _tool(item)
    for item in sorted(REGISTRY.values(), key=lambda a: a.name)
    if item.tier == "org_admin" and item.org_scope is not None
)
NAMES = {
    tool["name"]: name
    for tool, name in zip(
        TOOLS,
        [
            i.name
            for i in sorted(REGISTRY.values(), key=lambda a: a.name)
            if i.tier == "org_admin" and i.org_scope is not None
        ],
        strict=True,
    )
}


async def run_tool(reader: Any, name: str, args: dict[str, Any]) -> Any:
    from ac_platform.admin_actions.http import run_for_reader

    return await run_for_reader(reader, NAMES[name], args)
