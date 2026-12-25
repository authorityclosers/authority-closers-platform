"""Anthropic's Claude for AI replies: one request, one JSON answer.

Plain HTTPS like the app's other model makers (no new library). The key is read from this
process's environment, which only the AI replies runner has (``claude_key``). Nothing here
logs a prompt, an answer or the key, and a request is never sent twice.
"""

from __future__ import annotations

import json
import os
from typing import Any, Final

import httpx

from ac_platform.call_data.provider import Answer, ProviderFailure

KEY: Final[str] = "ANTHROPIC_API_KEY"
#: A key made for a whole organisation says with every request which workspace it works in.
#: Kept beside the key; a key made for one workspace needs none.
WORKSPACE: Final[str] = "ANTHROPIC_WORKSPACE_ID"
URL: Final[str] = "https://api.anthropic.com/v1/messages"
VERSION: Final[str] = "2023-06-01"
SECONDS: Final[float] = 40.0  # a chat waits: after this the other company is asked
MAX_TOKENS: Final[int] = 4000  # the thinking and the answer together


class Claude:
    def __init__(self, key: str | None = None, workspace: str | None = None) -> None:
        value = (os.environ.get(KEY, "") if key is None else key).strip()
        # What can't stand in a request header is no key: Google answers, nothing stops.
        self._key = value if all(32 < ord(char) < 127 for char in value) else ""
        # The environment's workspace belongs to the environment's key, never to another one.
        if workspace is None:
            workspace = os.environ.get(WORKSPACE, "") if key is None else ""
        workspace = workspace.strip()
        self._workspace = workspace if all(32 < ord(char) < 127 for char in workspace) else ""

    def __repr__(self) -> str:
        return f"Claude(ready={self.ready})"

    @property
    def ready(self) -> bool:
        return bool(self._key)

    def generate_json(
        self, *, model: str, system: str, user: str, schema: dict[str, Any], thinking: str
    ) -> Answer:
        """The answer and the maker's own usage counters; ``ProviderFailure`` otherwise, with
        the counters when the request was answered (and so is on the bill)."""
        if not self._key:
            raise ProviderFailure("credential_missing")
        body = {
            "model": model,
            "max_tokens": MAX_TOKENS,
            # The rules and the business, kept in the maker's cache for five minutes.
            "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
            "messages": [{"role": "user", "content": user}],
            "thinking": {"type": "adaptive"},
            "output_config": {
                "effort": thinking,
                "format": {
                    "type": "json_schema",
                    "schema": {**schema, "additionalProperties": False},
                },
            },
        }
        headers = {"x-api-key": self._key, "anthropic-version": VERSION}
        if self._workspace:
            headers["anthropic-workspace-id"] = self._workspace
        try:
            response = httpx.post(
                URL,
                headers=headers,
                json=body,
                timeout=httpx.Timeout(SECONDS, connect=10.0),
            )
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise ProviderFailure("unreachable") from None
        except httpx.HTTPError:
            # Sent, but no answer came: it may still be on the bill.
            raise ProviderFailure("timeout") from None
        if response.status_code != 200:
            raise ProviderFailure(f"provider_http_{response.status_code}")
        try:
            data = dict(response.json())
        except (ValueError, TypeError):
            raise ProviderFailure("unreadable_response") from None
        usage = data.get("usage")
        usage = dict(usage) if isinstance(usage, dict) else {}
        if data.get("stop_reason") == "refusal":
            # The model won't write this one: a person does, and nobody else is asked.
            return Answer({"reply": "", "handoff": True, "reason": "unsure"}, usage)
        if data.get("stop_reason") != "end_turn":  # cut off, or it broke the answer's form
            raise ProviderFailure("unfinished_answer", usage)
        try:
            said = "".join(
                block["text"] for block in data["content"] if block.get("type") == "text"
            )
            value = json.loads(said)
        except (KeyError, TypeError, AttributeError, ValueError):
            raise ProviderFailure("unreadable_answer", usage) from None
        return Answer(value=value, usage=usage)
