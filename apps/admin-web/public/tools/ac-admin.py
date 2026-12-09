#!/usr/bin/env python3
"""ac-admin: Authority Closers Admin from the command line, and as an MCP server.

Download from Admin (Accounts -> Integrations -> Staff keys). One file, Python 3.10+,
standard library only. Signs in with a staff key made in Admin by a verified control
account. The key is read from AC_ADMIN_KEY (or the OS keychain, service "ac-admin",
when the optional keyring package is installed). It is never a command-line argument,
so it stays out of shell history and process lists, and this tool never prints it.

    export AC_ADMIN_KEY=ac_live_...                        # ac_stg_... / ac_dev_... elsewhere
    export AC_ADMIN_BASE=https://admin.authorityclosers.com  # the default

    ac-admin settings list                 # every setting, its value now, whether it changes here
    ac-admin settings get ID               # one setting: value, revision, options or bounds
    ac-admin settings set ID VALUE [--reason TEXT]
    ac-admin orgs                          # organisations and workspaces, with their kind
    ac-admin calls [--organisation ID] [--status S] [--limit N]   # newest calls first
    ac-admin call-map CALL_ID              # one call's stages: C1 to C6, reads, review
    ac-admin review-queue [--pipeline KEY] [--limit N]
    ac-admin health [--days N]             # analysis health: finished, failed, stuck, cost
    ac-admin raise AREA [--to RUPEES]      # one click: raise an AI cap and resume the waiting
    ac-admin operator TOOL [JSON]          # platform operator: organisations, people, lead rules
                                           # (needs operator:read / operator:write and your
                                           # platform access); TOOL is an MCP tool name below
    ac-admin mcp                           # an MCP server on stdio (for AI assistants)

A key reaches the settings Admin lists (GET /v1/admin/settings); each change goes through
that area's own route, with its checks and audit. With admin:read it also makes
content-free reads (ids, states, times, counts, costs, model names; never transcripts,
quotes or report text). Output is JSON. Exit status 0 on success, 1 when Admin refused
(its answer is printed), 2 on a usage or connection problem.
"""

from __future__ import annotations

import argparse
import base64
import copy
import json
import os
import re
import sys
import urllib.error
import urllib.request
import uuid
from collections.abc import Callable, Mapping
from typing import Any
from urllib.parse import urlencode

DEFAULT_BASE = "https://admin.authorityclosers.com"
VERSION = "1.4.0"
TIMEOUT = 30
TRUE = {"true", "on", "yes", "1"}
FALSE = {"false", "off", "no", "0"}
KEY_SHAPE = re.compile(r"ac_[a-z]{2,8}_[A-Za-z0-9_-]{20,}")
# The one-click raises: area -> (where it reads, where it raises, the cap's pointer).
RAISES: dict[str, tuple[str, str, str]] = {
    "call-data-fast": (
        "/v1/admin/call-data",
        "/v1/admin/call-data/raise",
        "/config/fast/daily_cap_inr",
    ),
    "call-data-deep": (
        "/v1/admin/call-data",
        "/v1/admin/call-data/raise",
        "/config/deep/daily_cap_inr",
    ),
    "lead-ai": ("/v1/admin/lead-desk-ai", "/v1/admin/lead-desk-ai/raise", "/config/cap_inr"),
}
ACTION_NAME = re.compile(r"^[a-z_]{2,40}\.[a-z_]{2,60}$")
# MCP tools made from the admin actions are named sx_<area>_<verb> (the catalog's own names).
ACTION_TOOL = "sx_"
RUN_PROPERTIES: dict[str, Any] = {
    "apply": {
        "type": "boolean",
        "default": False,
        "description": "false (default) = dry run with before/after; true = make the change.",
    },
    "reason": {"type": "string", "maxLength": 200, "description": "Why (needed to apply)."},
    "request_id": {
        "type": "string",
        "maxLength": 100,
        "description": "Any unique text; the same one again replays and changes nothing.",
    },
    "snapshot_reference": {
        "type": "string",
        "description": "Production snapshot id, needed before a bulk action applies.",
    },
}
CALL_ID = re.compile(r"^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")


class ApiError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"{status}: {message}")
        self.status, self.message = status, message


class UsageError(ValueError):
    pass


Transport = Callable[[urllib.request.Request], tuple[int, bytes]]


def _urlopen(request: urllib.request.Request) -> tuple[int, bytes]:
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as response:  # noqa: S310
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def pointer(document: Any, path: str | None) -> Any:
    """RFC 6901 JSON pointer; None when any step is missing."""
    if path in (None, "", "/"):
        return document
    current = document
    for raw in str(path).lstrip("/").split("/"):
        part = raw.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict) and part in current:
            current = current[part]
        elif isinstance(current, list) and part.isdigit() and int(part) < len(current):
            current = current[int(part)]
        else:
            return None
    return current


class Client:
    """Admin settings for one staff key."""

    def __init__(self, key: str, base: str = DEFAULT_BASE, transport: Transport = _urlopen):
        if not key.startswith("ac_"):
            raise UsageError("Set AC_ADMIN_KEY to a staff key made in Admin (ac_...).")
        if not base.startswith("https://") and not base.startswith("http://127.0.0.1"):
            raise UsageError("AC_ADMIN_BASE must be https://")
        self._key, self.base, self.transport = key, base.rstrip("/"), transport
        self._manifest: dict[str, Any] | None = None

    def call(self, method: str, path: str, body: Any = None, idempotent: bool = False) -> Any:
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.base + path, data=data, method=method)  # noqa: S310
        request.add_header("Authorization", f"Bearer {self._key}")
        request.add_header("Accept", "application/json")
        request.add_header("User-Agent", f"ac-admin/{VERSION}")
        if data is not None:
            request.add_header("Content-Type", "application/json")
        if idempotent:
            request.add_header("Idempotency-Key", str(uuid.uuid4()))
        status, raw = self.transport(request)
        try:
            payload = json.loads(raw or b"null")
        except ValueError:
            payload = None
        if not 200 <= status < 300:
            detail = payload.get("detail") if isinstance(payload, dict) else None
            raise ApiError(status, detail if isinstance(detail, str) else "Admin refused.")
        return payload

    # ----- admin actions (owner, 10 Dec 2026): one definition, every channel -------------

    def actions(self) -> dict[str, Any]:
        """The admin actions this key may run, with their input schemas."""
        return self.call("GET", "/v1/platform/actions")  # type: ignore[no-any-return]

    def action(
        self,
        name: str,
        arguments: Mapping[str, Any],
        *,
        apply: bool = False,
        reason: str = "",
        request_id: str = "",
        snapshot_reference: str | None = None,
        channel: str = "cli",
    ) -> Any:
        """Run one admin action: a dry run unless ``apply``."""
        if not ACTION_NAME.match(name):
            raise UsageError(f"{name} is not an action name (area.verb_object).")
        body = {
            "input": dict(arguments),
            "apply": apply,
            "reason": reason,
            "request_id": request_id or (str(uuid.uuid4()) if apply else ""),
            "snapshot_reference": snapshot_reference,
        }
        data = json.dumps(body).encode()
        request = urllib.request.Request(  # noqa: S310
            f"{self.base}/v1/platform/actions/{name}", data=data, method="POST"
        )
        request.add_header("Authorization", f"Bearer {self._key}")
        request.add_header("Accept", "application/json")
        request.add_header("Content-Type", "application/json")
        request.add_header("User-Agent", f"ac-admin/{VERSION}")
        request.add_header("X-Admin-Channel", channel)
        status, raw = self.transport(request)
        try:
            payload = json.loads(raw or b"null")
        except ValueError:
            payload = None
        if not 200 <= status < 300:
            error = payload.get("error") if isinstance(payload, dict) else None
            detail = payload.get("detail") if isinstance(payload, dict) else None
            if isinstance(error, dict):
                raise ApiError(status, f"{error.get('code')}: {error.get('message')}")
            raise ApiError(status, detail if isinstance(detail, str) else "Admin refused.")
        return payload

    def manifest(self) -> dict[str, Any]:
        if self._manifest is None:
            self._manifest = self.call("GET", "/v1/admin/settings")
        return self._manifest

    def setting(self, setting_id: str) -> dict[str, Any]:
        for item in self.manifest().get("settings", []):
            if item.get("id") == setting_id:
                return dict(item)
        raise UsageError(f"No setting {setting_id!r}; see: ac-admin settings list")

    def _answers(self, items: list[dict[str, Any]]) -> dict[str, Any]:
        answers: dict[str, Any] = {}
        for item in items:
            path = item["read"]["path"]
            if path not in answers:
                try:
                    answers[path] = self.call("GET", path)
                except ApiError as error:
                    answers[path] = error
        return answers

    def list(self) -> list[dict[str, Any]]:
        items = list(self.manifest().get("settings", []))
        answers = self._answers(items)
        rows = []
        for item in items:
            answer = answers[item["read"]["path"]]
            rows.append(
                {
                    "id": item["id"],
                    "area": item.get("area_title") or item.get("area"),
                    "label": item["label"],
                    "value": None
                    if isinstance(answer, ApiError)
                    else pointer(answer, item["read"]["value"]),
                    "changes_here": item.get("write") is not None,
                }
            )
        return rows

    def get(self, setting_id: str) -> dict[str, Any]:
        item = self.setting(setting_id)
        answer = self.call("GET", item["read"]["path"])
        return {
            "id": item["id"],
            "label": item["label"],
            "kind": item["kind"],
            "value": pointer(answer, item["read"]["value"]),
            "revision": pointer(answer, item["read"].get("revision")),
            "options": options(item, answer),
            "minimum": item.get("minimum"),
            "maximum": maximum(item, answer),
            "changes_here": item.get("write") is not None,
            "why_not": item.get("why_not"),
            "help": item.get("help"),
        }

    # Content-free reads (the key needs admin:read).

    def read(self, path: str, query: Mapping[str, Any] | None = None) -> Any:
        chosen = {key: value for key, value in (query or {}).items() if value not in (None, "")}
        return self.call("GET", path + (f"?{urlencode(chosen)}" if chosen else ""))

    def organisations(self) -> Any:
        return self.read("/v1/platform/workspaces")

    # ----- platform operator (operator:read / operator:write) ----------------------------

    def operator(self, name: str, args: dict[str, Any]) -> Any:
        """One operator tool. Every change needs a plain ``reason`` (3 to 200 characters)."""
        base = "/v1/platform/organisations"

        def tenant() -> str:
            value = str(args.get("organisation_id", ""))
            if not CALL_ID.match(value):
                raise UsageError("organisation_id must be an id from operator_list_organisations.")
            return f"{base}/{value}"

        def person() -> str:
            value = str(args.get("person_id", ""))
            if not CALL_ID.match(value):
                raise UsageError("person_id must be an id from operator_get_members.")
            return value

        def reason() -> dict[str, Any]:
            text = str(args.get("reason", "")).strip()
            if not 3 <= len(text) <= 200:
                raise UsageError("Give a short reason (3 to 200 characters) for this change.")
            return {"reason": text}

        if name == "operator_list_organisations":
            return self.call("GET", base)
        if name == "operator_get_members":
            return self.call("GET", tenant() + "/members")
        if name == "operator_get_lead_rules":
            return self.call("GET", tenant() + "/lead-rules")
        if name == "operator_create_organisation":
            body = {**reason(), "name": str(args["name"]), "owner_email": str(args["owner_email"])}
            return self.call("POST", base, body, idempotent=True)
        if name == "operator_add_member":
            body = {
                **reason(),
                "email": str(args["email"]),
                "role": str(args.get("role", "member")),
            }
            return self.call("POST", tenant() + "/members", body, idempotent=True)
        if name == "operator_set_role":
            body = {**reason(), "role": str(args["role"])}
            return self.call("PATCH", f"{tenant()}/members/{person()}", body, idempotent=True)
        if name == "operator_remove_member":
            return self.call("DELETE", f"{tenant()}/members/{person()}", reason(), idempotent=True)
        if name == "operator_transfer_owner":
            body = {**reason(), "person_id": person()}
            return self.call("POST", tenant() + "/owner", body, idempotent=True)
        if name == "operator_cancel_invite":
            invite = str(args.get("invite_id", ""))
            if not CALL_ID.match(invite):
                raise UsageError("invite_id must be an id from operator_get_members.")
            return self.call("DELETE", f"{tenant()}/invites/{invite}", reason(), idempotent=True)
        if name == "operator_set_lead_rules":
            body = {
                **reason(),
                "expected_revision": args["expected_revision"],
                "rules": args.get("rules", []),
                "value_answer": args.get("value_answer"),
            }
            return self.call("PUT", tenant() + "/lead-rules", body, idempotent=True)
        raise KeyError(name)

    def calls(
        self, organisation: str | None = None, status: str | None = None, limit: Any = 50
    ) -> Any:
        if organisation is not None and not CALL_ID.match(organisation):
            raise UsageError("--organisation takes an organisation id (see: ac-admin orgs).")
        return self.read(
            "/v1/admin/conversation/calls",
            {"organisation": organisation, "status": status, "limit": _bounded(limit, 100)},
        )

    def call_map(self, call_id: str) -> Any:
        if not CALL_ID.match(call_id):
            raise UsageError("Give a call id (see: ac-admin calls).")
        return self.read(f"/v1/admin/call-data/calls/{call_id.lower()}/map")

    def review_queue(self, pipeline: str = "analysis-sales", limit: Any = 50) -> Any:
        return self.read(
            "/v1/admin/conversation/review/queue",
            {"pipeline": pipeline, "limit": _bounded(limit, 100)},
        )

    def health(self, days: Any = 7) -> Any:
        return self.read("/v1/admin/conversation/health", {"days": _bounded(days, 30)})

    def raise_cap(self, area: str, to: Any = None) -> Any:
        """One click, as in Admin: a higher cap, and the waiting work resumes. Call data
        needs --to (rupees a day); AI replies take the next preset when it is left out."""
        if area not in RAISES:
            raise UsageError(f"Choose one of: {', '.join(RAISES)}")
        read, change, cap = RAISES[area]
        answer = self.call("GET", read)
        now = pointer(answer, cap)
        body: dict[str, Any] = {"expected_revision": pointer(answer, "/revision")}
        if to is not None:
            target = _bounded(to, 50_000)
            if isinstance(now, int) and target <= now:
                raise UsageError(f"Raise it above the cap now, ₹{now}.")
            body["cap_inr" if area == "lead-ai" else "daily_cap_inr"] = target
        elif area != "lead-ai":
            raise UsageError("Give --to: the new daily cap in rupees.")
        if area != "lead-ai":
            body["pipeline"] = area.rsplit("-", 1)[1]
        return self.call("POST", change, body, idempotent=True)

    def set(self, setting_id: str, text: str, reason: str | None = None) -> Any:
        item = self.setting(setting_id)
        write = item.get("write")
        if write is None:
            raise UsageError(item.get("why_not") or "This setting is changed on its page.")
        answer = self.call("GET", item["read"]["path"])
        value = parse(item, answer, text)
        body = request_body(item, answer, value, reason)
        return self.call(
            write["method"], write["path"], body, idempotent=bool(write.get("idempotency_key"))
        )


def _bounded(value: Any, high: int) -> int:
    if isinstance(value, bool):
        raise UsageError("Give a whole number.")
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise UsageError("Give a whole number.") from None
    if not 1 <= number <= high:
        raise UsageError(f"Between 1 and {high}.")
    return number


def options(item: Mapping[str, Any], answer: Any) -> list[str]:
    source = item.get("options_from")
    if source:
        menu = pointer(answer, source["list"]) or []
        return [str(entry.get(source["value"])) for entry in menu if isinstance(entry, dict)]
    return [str(option["value"]) for option in item.get("options") or []]


def maximum(item: Mapping[str, Any], answer: Any) -> Any:
    found = pointer(answer, item.get("maximum_from")) if item.get("maximum_from") else None
    return found if isinstance(found, int) else item.get("maximum")


def parse(item: Mapping[str, Any], answer: Any, text: str) -> Any:
    """The typed value from what was typed: words for on/off, rupees for money."""
    kind, word = item["kind"], text.strip()
    if kind == "bool":
        labels = {str(v).lower(): k == "true" for k, v in (item.get("labels") or {}).items()}
        lowered = word.lower()
        if lowered in TRUE or labels.get(lowered) is True:
            return True
        if lowered in FALSE or labels.get(lowered) is False:
            return False
        raise UsageError("Give true or false (or the setting's own words, e.g. paused).")
    if kind == "enum":
        allowed = options(item, answer)
        if word not in allowed:
            raise UsageError(f"Choose one of: {', '.join(allowed)}")
        return word
    if kind in ("int", "money_paise"):
        try:
            number = float(word)
        except ValueError:
            raise UsageError("Give a number.") from None
        value = round(number * 100) if kind == "money_paise" else round(number)
        low, high = item.get("minimum"), maximum(item, answer)
        if (low is not None and value < low) or (high is not None and value > high):
            scale = 100 if kind == "money_paise" else 1
            raise UsageError(f"Between {(low or 0) / scale:g} and {(high or 0) / scale:g}.")
        return value
    return word


def request_body(
    item: Mapping[str, Any], answer: Any, value: Any, reason: str | None = None
) -> dict[str, Any]:
    """The same steps as Admin's registry: revision, merge, reason."""
    write = item["write"]
    if write.get("needs_reason") and not (reason and reason.strip()):
        raise UsageError("This change needs --reason.")
    merged: Any = None
    if write.get("merge"):
        merged = copy.deepcopy(pointer(answer, write["merge"]["container"]))
        if not isinstance(merged, dict):
            raise UsageError("The current settings could not be read.")
        target = merged
        for part in write["merge"]["key"][:-1]:
            target = target.setdefault(part, {})
        target[write["merge"]["key"][-1]] = value
    fill = {
        "$value": value,
        "$revision": pointer(answer, item["read"].get("revision"))
        if item["read"].get("revision")
        else None,
        "$reason": (reason or "").strip(),
        "$merged": merged,
    }
    return {
        key: fill[template] if isinstance(template, str) and template in fill else template
        for key, template in write["body"].items()
    }


# ----- MCP (Model Context Protocol) over stdio ------------------------------------

PROTOCOL = "2025-06-18"
TOOLS: list[dict[str, Any]] = [
    {
        "name": "list_settings",
        "description": "Every Authority Closers Admin setting, its value now and whether it "
        "can be changed with this key.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "get_setting",
        "description": "One Admin setting: its value, revision, and the options or bounds a "
        "change must respect.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "Setting id from list_settings"}
            },
            "required": ["id"],
        },
    },
    {
        "name": "set_setting",
        "description": "Change one Admin setting through its area's own checks and audit. "
        "Values are words: true/false (or the setting's own words), an option, a number, or "
        "rupees for money. Some changes need a reason.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "id": {"type": "string"},
                "value": {"type": "string"},
                "reason": {"type": "string"},
            },
            "required": ["id", "value"],
        },
    },
    {
        "name": "raise_cap",
        "description": "One click, as in Admin: raise an AI cap so the waiting work resumes "
        "(audited as a cap raise). Areas: call-data-fast, call-data-deep (give to: rupees a "
        "day) and lead-ai (to left out: the next preset). Needs settings:write.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "area": {"type": "string", "enum": ["call-data-fast", "call-data-deep", "lead-ai"]},
                "to": {"type": "integer", "minimum": 1},
            },
            "required": ["area"],
        },
    },
    {
        "name": "list_organisations",
        "description": "Every organisation and workspace Admin knows, with its kind "
        "(company, customer, personal, sandbox, operations). Needs admin:read.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "list_calls",
        "description": "The newest analysed calls, optionally for one organisation or "
        "status: ids, organisation, salesperson, status, language, length, provider and "
        "model. No call content. Needs admin:read.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "organisation": {"type": "string", "description": "Organisation id"},
                "status": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
        },
    },
    {
        "name": "get_call_map",
        "description": "One call's stages, C1 audio check to C6 published, the fast and "
        "deep reads and review: status, start and finish, time, cost, provider and model. "
        "No call content. Needs admin:read.",
        "inputSchema": {
            "type": "object",
            "properties": {"call_id": {"type": "string"}},
            "required": ["call_id"],
        },
    },
    {
        "name": "get_review_queue",
        "description": "Calls a review pipeline samples for gold reviewers, newest first, "
        "with progress. Needs admin:read.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pipeline": {"type": "string", "description": "Default analysis-sales"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
        },
    },
    {
        "name": "get_health",
        "description": "Analysis health over 1 to 30 days: jobs finished, failed and "
        "stuck, timings and cost per minute. Needs admin:read.",
        "inputSchema": {
            "type": "object",
            "properties": {"days": {"type": "integer", "minimum": 1, "maximum": 30}},
        },
    },
]

_ORG = {"type": "string", "description": "Organisation id from operator_list_organisations"}
_PERSON = {"type": "string", "description": "Person id from operator_get_members"}
_WHY = {"type": "string", "minLength": 3, "maxLength": 200, "description": "Why, in a line"}
_ROLE = {"type": "string", "enum": ["admin", "manager", "member", "viewer", "finance"]}
_OPERATOR = "Platform operator tool; needs operator scopes and platform access. "
OPERATOR_TOOLS: list[dict[str, Any]] = [
    {
        "name": "operator_list_organisations",
        "description": _OPERATOR + "Every client organisation: id, name, owner, people, seats.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "operator_get_members",
        "description": _OPERATOR + "An organisation's people (roles) and pending invites.",
        "inputSchema": {
            "type": "object",
            "properties": {"organisation_id": _ORG},
            "required": ["organisation_id"],
        },
    },
    {
        "name": "operator_create_organisation",
        "description": _OPERATOR + "Makes a new client organisation owned by owner_email, who "
        "must already have a Sales X-Ray account with a verified e-mail.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "minLength": 2, "maxLength": 80},
                "owner_email": {"type": "string"},
                "reason": _WHY,
            },
            "required": ["name", "owner_email", "reason"],
        },
    },
    {
        "name": "operator_add_member",
        "description": _OPERATOR + "Adds or invites a person to an organisation with a role.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "organisation_id": _ORG,
                "email": {"type": "string"},
                "role": _ROLE,
                "reason": _WHY,
            },
            "required": ["organisation_id", "email", "role", "reason"],
        },
    },
    {
        "name": "operator_set_role",
        "description": _OPERATOR + "Changes a person's role (not the owner's; use transfer).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "organisation_id": _ORG,
                "person_id": _PERSON,
                "role": _ROLE,
                "reason": _WHY,
            },
            "required": ["organisation_id", "person_id", "role", "reason"],
        },
    },
    {
        "name": "operator_remove_member",
        "description": _OPERATOR + "Removes a person from an organisation (never the owner).",
        "inputSchema": {
            "type": "object",
            "properties": {"organisation_id": _ORG, "person_id": _PERSON, "reason": _WHY},
            "required": ["organisation_id", "person_id", "reason"],
        },
    },
    {
        "name": "operator_transfer_owner",
        "description": _OPERATOR + "Makes another member the owner; the old owner becomes an "
        "admin. Ask the owner of AC before using this.",
        "inputSchema": {
            "type": "object",
            "properties": {"organisation_id": _ORG, "person_id": _PERSON, "reason": _WHY},
            "required": ["organisation_id", "person_id", "reason"],
        },
    },
    {
        "name": "operator_cancel_invite",
        "description": _OPERATOR + "Cancels a pending invite.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "organisation_id": _ORG,
                "invite_id": {"type": "string"},
                "reason": _WHY,
            },
            "required": ["organisation_id", "invite_id", "reason"],
        },
    },
    {
        "name": "operator_get_lead_rules",
        "description": _OPERATOR + "An organisation's lead rules (who gets new leads), its "
        "revision, the lead sources a rule can name and the sellers it can give to.",
        "inputSchema": {
            "type": "object",
            "properties": {"organisation_id": _ORG},
            "required": ["organisation_id"],
        },
    },
    {
        "name": "operator_set_lead_rules",
        "description": _OPERATOR + "Replaces ALL the organisation's lead rules, top to bottom. "
        "Read them first (operator_get_lead_rules) and send its revision as expected_revision. "
        "A rule: {name, enabled, when: [{field: source|city|language|interest|answer|value, "
        "values: [...]}], give_to: [person ids], shares: [percent per person, optional]}.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "organisation_id": _ORG,
                "expected_revision": {"type": "integer", "minimum": 0},
                "rules": {"type": "array", "items": {"type": "object"}, "maxItems": 30},
                "value_answer": {"type": "string"},
                "reason": _WHY,
            },
            "required": ["organisation_id", "expected_revision", "rules", "reason"],
        },
    },
]
TOOLS.extend(OPERATOR_TOOLS)
OPERATOR_NAMES = frozenset(tool["name"] for tool in OPERATOR_TOOLS)


def action_tools(client: Client) -> list[dict[str, Any]]:
    """One MCP tool per admin action this key may run, from the server's catalog: a new
    action on the server is a new tool here with no new ac-admin."""
    try:
        catalog = client.actions()
    except (ApiError, OSError):
        return []
    tools = []
    for row in catalog.get("actions", []):
        schema = dict(row.get("input_schema") or {})
        properties = dict(schema.get("properties") or {})
        if row.get("writes"):
            properties.update(RUN_PROPERTIES)
        shape: dict[str, Any] = {"type": "object", "properties": properties}
        if schema.get("required"):
            shape["required"] = schema["required"]
        if schema.get("$defs"):
            shape["$defs"] = schema["$defs"]
        words = f"{row.get('title')}. {row.get('notes') or ''}".strip()
        if row.get("writes"):
            words += " A dry run unless apply is true; reason is needed to apply."
        tools.append(
            {
                "name": ACTION_TOOL + str(row["name"]).replace(".", "__"),
                "description": f"[{row.get('tier')}] {words}",
                "inputSchema": shape,
                "annotations": {
                    "title": row.get("title"),
                    "readOnlyHint": not row.get("writes"),
                    "destructiveHint": bool(row.get("destructive")),
                },
            }
        )
    return tools


def _run_action_tool(client: Client, name: str, args: dict[str, Any]) -> Any:
    action = name[len(ACTION_TOOL) :].replace("__", ".", 1)
    arguments = {k: v for k, v in args.items() if k not in RUN_PROPERTIES}
    return client.action(
        action,
        arguments,
        apply=bool(args.get("apply", False)),
        reason=str(args.get("reason") or ""),
        request_id=str(args.get("request_id") or ""),
        snapshot_reference=args.get("snapshot_reference"),
        channel="mcp",
    )


def _tool(client: Client, name: str, args: dict[str, Any]) -> Any:
    if name.startswith(ACTION_TOOL):
        return _run_action_tool(client, name, args)
    if name == "list_settings":
        return client.list()
    if name == "get_setting":
        return client.get(str(args["id"]))
    if name == "set_setting":
        return client.set(str(args["id"]), str(args["value"]), args.get("reason"))
    if name == "raise_cap":
        return client.raise_cap(str(args["area"]), args.get("to"))
    if name == "list_organisations":
        return client.organisations()
    if name == "list_calls":
        return client.calls(args.get("organisation"), args.get("status"), args.get("limit", 50))
    if name == "get_call_map":
        return client.call_map(str(args["call_id"]))
    if name == "get_review_queue":
        return client.review_queue(
            str(args.get("pipeline") or "analysis-sales"), args.get("limit", 50)
        )
    if name == "get_health":
        return client.health(args.get("days", 7))
    if name in OPERATOR_NAMES:
        return client.operator(name, args)
    raise KeyError(name)


def handle(client: Client, message: dict[str, Any]) -> dict[str, Any] | None:
    """One JSON-RPC request in, its response out (None for a notification)."""
    method, ident = message.get("method"), message.get("id")
    if ident is None:
        return None
    if method == "initialize":
        result: Any = {
            "protocolVersion": PROTOCOL,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "ac-admin", "version": VERSION},
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": [*TOOLS, *action_tools(client)]}
    elif method == "tools/call":
        params = message.get("params") or {}
        try:
            data = _tool(client, str(params.get("name")), dict(params.get("arguments") or {}))
            result = {"content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}]}
        except (ApiError, UsageError) as error:
            text = f"Admin refused: {error}"
            result = {"content": [{"type": "text", "text": text}], "isError": True}
        except KeyError as error:
            return {
                "jsonrpc": "2.0",
                "id": ident,
                "error": {"code": -32602, "message": f"Unknown tool or argument: {error}"},
            }
        except OSError as error:
            result = {
                "content": [
                    {"type": "text", "text": f"Could not reach Admin: {type(error).__name__}"}
                ],
                "isError": True,
            }
    else:
        return {
            "jsonrpc": "2.0",
            "id": ident,
            "error": {"code": -32601, "message": f"Method not found: {method}"},
        }
    return {"jsonrpc": "2.0", "id": ident, "result": result}


def serve(client: Client, stdin: Any = sys.stdin, stdout: Any = sys.stdout) -> None:
    for line in stdin:
        if not line.strip():
            continue
        try:
            message = json.loads(line)
        except ValueError:
            reply: dict[str, Any] | None = {
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": "Parse error"},
            }
        else:
            reply = handle(client, message) if isinstance(message, dict) else None
        if reply is not None:
            stdout.write(json.dumps(reply, ensure_ascii=False) + "\n")
            stdout.flush()


# ----- command line --------------------------------------------------------------


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ac-admin", description="Admin, by staff key.")
    parser.add_argument("--version", action="version", version=f"ac-admin {VERSION}")
    commands = parser.add_subparsers(dest="command", required=True)
    settings = commands.add_parser("settings").add_subparsers(dest="action", required=True)
    settings.add_parser("list")
    get = settings.add_parser("get")
    get.add_argument("id")
    change = settings.add_parser("set")
    change.add_argument("id")
    change.add_argument("value")
    change.add_argument("--reason")
    commands.add_parser("orgs")
    calls = commands.add_parser("calls")
    calls.add_argument("--organisation")
    calls.add_argument("--status")
    calls.add_argument("--limit", type=int, default=50)
    call_map = commands.add_parser("call-map")
    call_map.add_argument("call_id")
    queue = commands.add_parser("review-queue")
    queue.add_argument("--pipeline", default="analysis-sales")
    queue.add_argument("--limit", type=int, default=50)
    health = commands.add_parser("health")
    health.add_argument("--days", type=int, default=7)
    lift = commands.add_parser("raise")
    lift.add_argument("area", choices=sorted(RAISES))
    lift.add_argument("--to", type=int)
    operate = commands.add_parser("operator")
    operate.add_argument("tool", choices=sorted(OPERATOR_NAMES))
    operate.add_argument("arguments", nargs="?", default="{}", help="the tool's arguments, JSON")
    act = commands.add_parser(
        "action", help="admin actions: list, show NAME, run NAME (a dry run unless --apply)"
    ).add_subparsers(dest="action", required=True)
    act.add_parser("list")
    show = act.add_parser("show")
    show.add_argument("name")
    go = act.add_parser("run")
    go.add_argument("name")
    go.add_argument("arguments", nargs="?", default="{}", help="the action's input, JSON")
    go.add_argument("--set", action="append", default=[], metavar="FIELD=VALUE")
    go.add_argument(
        "--file",
        action="append",
        default=[],
        metavar="FIELD=PATH",
        help="read a file into FIELD as base64 (e.g. image_base64=logo.png)",
    )
    go.add_argument("--apply", action="store_true")
    go.add_argument("--reason", default="")
    go.add_argument("--request-id", default="")
    go.add_argument("--snapshot-reference")
    commands.add_parser("mcp")
    return parser


TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}


def action_input(text: str, sets: list[str], files: list[str]) -> dict[str, Any]:
    """The action's input from JSON, FIELD=VALUE pairs and FIELD=PATH files."""
    try:
        chosen = json.loads(text)
    except ValueError:
        raise UsageError("The input must be a JSON object.") from None
    if not isinstance(chosen, dict):
        raise UsageError("The input must be a JSON object.")
    for pair in sets:
        field, sep, value = pair.partition("=")
        if not sep or not field:
            raise UsageError(f"--set needs FIELD=VALUE, got {pair!r}")
        lowered = value.lower()
        chosen[field] = True if lowered == "true" else False if lowered == "false" else value
    for pair in files:
        field, sep, path = pair.partition("=")
        if not sep or not field:
            raise UsageError(f"--file needs FIELD=PATH, got {pair!r}")
        try:
            with open(os.path.expanduser(path), "rb") as handle:
                blob = handle.read()
        except OSError as error:
            raise UsageError(f"Could not read {path}: {error.strerror}") from None
        chosen[field] = base64.b64encode(blob).decode("ascii")
        suffix = os.path.splitext(path)[1].lower()
        if suffix in TYPES and "content_type" not in chosen:
            chosen["content_type"] = TYPES[suffix]
    return chosen


def _key(environ: Mapping[str, str]) -> str:
    key = environ.get("AC_ADMIN_KEY", "")
    if key:
        return key
    try:  # optional: the OS keychain, when the keyring package is installed
        import keyring  # type: ignore[import-not-found]

        return keyring.get_password("ac-admin", "default") or ""
    except Exception:  # noqa: BLE001 - no keychain is not an error
        return ""


def main(
    argv: list[str] | None = None,
    environ: Mapping[str, str] | None = None,
    transport: Transport = _urlopen,
    stdout: Any = None,
    stderr: Any = None,
) -> int:
    out, err = stdout or sys.stdout, stderr or sys.stderr
    arguments = list(sys.argv[1:] if argv is None else argv)
    # A key in the arguments would sit in shell history and process lists: refuse it.
    if any(KEY_SHAPE.search(argument) for argument in arguments):
        print("Never pass the key as an argument; set AC_ADMIN_KEY instead.", file=err)
        return 2
    args = _parser().parse_args(arguments)
    env = os.environ if environ is None else environ
    try:
        client = Client(_key(env), env.get("AC_ADMIN_BASE", DEFAULT_BASE), transport)
    except UsageError as error:
        print(str(error), file=err)
        return 2
    if args.command == "mcp":
        serve(client)
        return 0
    try:
        if args.command == "action":
            if args.action == "list":
                catalog = client.actions()
                result: Any = {
                    "tier": catalog.get("tier"),
                    "may_write": catalog.get("may_write"),
                    "actions": [
                        {k: row.get(k) for k in ("name", "title", "writes", "tier", "destructive")}
                        for row in catalog.get("actions", [])
                    ],
                }
            elif args.action == "show":
                rows = [r for r in client.actions().get("actions", []) if r["name"] == args.name]
                if not rows:
                    raise UsageError(f"No action {args.name} for this key.")
                result = rows[0]
            else:
                result = client.action(
                    args.name,
                    action_input(args.arguments, args.set, args.file),
                    apply=args.apply,
                    reason=args.reason,
                    request_id=args.request_id,
                    snapshot_reference=args.snapshot_reference,
                )
            print(json.dumps(result, indent=2, ensure_ascii=False), file=out)
            return 0
        if args.command == "operator":
            try:
                chosen = json.loads(args.arguments)
            except ValueError:
                raise UsageError("The arguments must be a JSON object.") from None
            if not isinstance(chosen, dict):
                raise UsageError("The arguments must be a JSON object.")
            result = client.operator(args.tool, chosen)
        elif args.command == "orgs":
            result = client.organisations()
        elif args.command == "calls":
            result = client.calls(args.organisation, args.status, args.limit)
        elif args.command == "call-map":
            result = client.call_map(args.call_id)
        elif args.command == "review-queue":
            result = client.review_queue(args.pipeline, args.limit)
        elif args.command == "health":
            result = client.health(args.days)
        elif args.command == "raise":
            result = client.raise_cap(args.area, args.to)
        elif args.action == "list":
            result = client.list()
        elif args.action == "get":
            result = client.get(args.id)
        else:
            result = client.set(args.id, args.value, args.reason)
    except ApiError as error:
        print(json.dumps({"error": {"status": error.status, "message": error.message}}), file=err)
        return 1
    except UsageError as error:
        print(str(error), file=err)
        return 2
    except OSError as error:
        print(f"Could not reach Admin: {type(error).__name__}", file=err)
        return 2
    print(json.dumps(result, indent=2, ensure_ascii=False), file=out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
