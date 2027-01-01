"""The one AI company this asks, and the web search that comes with it.

Two requests make one look. ``search`` may use the maker's own web search and nothing else;
it brings back sentences with their pages. ``arrange`` has no tools at all: it puts numbered
pieces in order as JSON. A page's words therefore never reach a request that could act.

The key is read from this process's environment, which only the runner has. Nothing here
logs a prompt, an answer or the key, and a request is never sent twice.

**The privacy page.** A company is asked only once the public privacy page names it for this
(``apps/sales-xray-web/app/policy-content.tsx``). It names none yet, so ``ready`` is false
even with a key: the name joins here in the change that writes it there, never before.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Final, Protocol

import httpx

from ac_platform.call_data.provider import Answer, ProviderFailure
from ac_platform.conversation_intelligence.admin_pricing import FX_USD_TO_INR, usage_inr
from ac_platform.lead_desk.ai_replies.claude import KEY, URL, VERSION, WORKSPACE
from ac_platform.market_watch.rules import Piece

COMPANY: Final = "anthropic"
MODEL: Final = "claude-sonnet-5-6"
MARKET_ON_THE_PRIVACY_PAGE: Final[tuple[str, ...]] = ()
#: The maker's list price, 26 Dec 2026: ten dollars for a thousand searches.
SEARCH_USD: Final = Decimal("0.01")
SECONDS: Final = 180.0
MOST_TOKENS: Final = 8000  # the thinking, which this model always does, and the answer


def named(company: str = COMPANY) -> bool:
    return company in MARKET_ON_THE_PRIVACY_PAGE


@dataclass(frozen=True, slots=True)
class Found:
    pieces: list[Piece]
    usage: dict[str, Any] = field(default_factory=dict)


class Maker(Protocol):
    @property
    def ready(self) -> bool: ...

    def search(self, *, system: str, user: str, city: str, searches: int) -> Found: ...

    def arrange(self, *, system: str, user: str, schema: dict[str, Any]) -> Answer: ...


def _count(usage: dict[str, Any], key: str) -> int:
    value = usage.get(key)
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def searches_of(usage: dict[str, Any]) -> int:
    tools = usage.get("server_tool_use")
    return _count(tools, "web_search_requests") if isinstance(tools, dict) else 0


def attempt(usage: dict[str, Any]) -> dict[str, Any]:
    """One request as the spend page counts it: tokens, searches and list-price rupees."""
    fresh, cached, written, output = (
        _count(usage, key)
        for key in (
            "input_tokens",
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
            "output_tokens",
        )
    )
    searches = searches_of(usage)
    tokens = usage_inr(COMPANY, MODEL, fresh=fresh, cached=cached, written=written, output=output)
    cost = tokens + (searches * SEARCH_USD * Decimal(FX_USD_TO_INR)).quantize(Decimal("0.0001"))
    return {
        "provider": COMPANY,
        "model": MODEL,
        "input_tokens": fresh + cached + written,
        "output_tokens": output,
        "searches": searches,
        "cost_inr": str(cost),
    }


def pieces_of(content: Any) -> list[Piece]:
    """Every cited sentence with its page. A sentence without a page is no piece."""
    blocks = [block for block in content if isinstance(block, dict)] if content else []
    aged: dict[str, str] = {}
    for block in blocks:
        if block.get("type") != "web_search_tool_result":
            continue
        results = block.get("content")  # a list, or one error
        for result in results if isinstance(results, list) else []:
            if isinstance(result, dict) and isinstance(result.get("url"), str):
                aged[result["url"]] = str(result.get("page_age") or "")
    found = []
    for block in blocks:
        if block.get("type") != "text":
            continue
        for cited in block.get("citations") or []:
            url = cited.get("url") if isinstance(cited, dict) else None
            # Only a page this very search returned.
            if not isinstance(url, str) or url not in aged:
                continue
            found.append(
                Piece(
                    said=str(block.get("text") or ""),
                    url=url,
                    title=str(cited.get("title") or ""),
                    quote=str(cited.get("cited_text") or ""),
                    aged=aged[url],
                )
            )
    return found


def searched(content: Any) -> bool:
    """Whether one search came back with an answer, be it an empty one. An error is none."""
    return any(
        isinstance(block, dict)
        and block.get("type") == "web_search_tool_result"
        and isinstance(block.get("content"), list)
        for block in content or []
    )


class Claude:
    def __init__(self, key: str | None = None) -> None:
        value = (os.environ.get(KEY, "") if key is None else key).strip()
        self._key = value if all(32 < ord(char) < 127 for char in value) else ""
        # The environment's workspace belongs to the environment's key, never to another one.
        workspace = os.environ.get(WORKSPACE, "").strip() if key is None else ""
        self._workspace = workspace if all(32 < ord(char) < 127 for char in workspace) else ""

    def __repr__(self) -> str:
        return f"Claude(ready={self.ready})"

    @property
    def ready(self) -> bool:
        return bool(self._key) and named()

    def _ask(self, body: dict[str, Any]) -> dict[str, Any]:
        if not self.ready:
            raise ProviderFailure("not_named_or_no_key")
        headers = {"x-api-key": self._key, "anthropic-version": VERSION}
        if self._workspace:
            headers["anthropic-workspace-id"] = self._workspace
        try:
            response = httpx.post(
                URL,
                headers=headers,
                json={"model": MODEL, "max_tokens": MOST_TOKENS, **body},
                timeout=httpx.Timeout(SECONDS, connect=10.0),
            )
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise ProviderFailure("unreachable") from None
        except httpx.HTTPError:
            raise ProviderFailure("timeout") from None  # it may still be on the bill
        if response.status_code != 200:
            raise ProviderFailure(f"provider_http_{response.status_code}")
        try:
            data = dict(response.json())
        except (ValueError, TypeError):
            raise ProviderFailure("unreadable_response") from None
        data["usage"] = dict(data["usage"]) if isinstance(data.get("usage"), dict) else {}
        return data

    def search(self, *, system: str, user: str, city: str, searches: int) -> Found:
        place = {"type": "approximate", "country": "IN", "timezone": "Asia/Kolkata"}
        data = self._ask(
            {
                "system": system,
                "messages": [{"role": "user", "content": user}],
                "output_config": {"effort": "medium"},
                "tools": [
                    {
                        "type": "web_search_20250305",
                        "name": "web_search",
                        "max_uses": searches,
                        "user_location": {**place, "city": city} if city else place,
                    }
                ],
            }
        )
        content = data.get("content")
        pieces = pieces_of(content)
        # A search that was cut short still brings what it found; it is not asked on. One that
        # broke or stopped with nothing is a failure, never "nobody sells this": what stands
        # on the page stays, and it is looked up again another day.
        if not pieces and (data.get("stop_reason") != "end_turn" or not searched(content)):
            raise ProviderFailure("search_unavailable", data["usage"])
        return Found(pieces, data["usage"])

    def arrange(self, *, system: str, user: str, schema: dict[str, Any]) -> Answer:
        data = self._ask(
            {
                "system": system,
                "messages": [{"role": "user", "content": user}],
                "output_config": {
                    "effort": "low",
                    "format": {"type": "json_schema", "schema": schema},
                },
            }
        )
        if data.get("stop_reason") != "end_turn":
            raise ProviderFailure("unfinished_answer", data["usage"])
        try:
            said = "".join(b["text"] for b in data["content"] if b.get("type") == "text")
            return Answer(value=json.loads(said), usage=data["usage"])
        except (KeyError, TypeError, AttributeError, ValueError):
            raise ProviderFailure("unreadable_answer", data["usage"]) from None
