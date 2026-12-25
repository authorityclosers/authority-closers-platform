"""Bounded provider transports and normalized text/tool/stream protocol.

No provider error body or HTTP exception is retained. Custom destinations are
resolved on each request and pinned to a public IP with TLS SNI for the original
host. Redirects and proxy inheritance are disabled. Never sends keys in a URL.
"""

from __future__ import annotations

import ipaddress
import json
import re
import socket
from collections.abc import Callable, Iterator
from contextlib import closing
from dataclasses import dataclass, field, replace
from typing import Any, Literal, Protocol
from urllib.parse import quote, urlsplit

import httpx

Kind = Literal[
    "anthropic", "openai", "gemini", "xai", "openai_compatible", "deepgram", "elevenlabs"
]
BASES: dict[str, str] = {
    "anthropic": "https://api.anthropic.com/v1",
    "openai": "https://api.openai.com/v1",
    "gemini": "https://generativelanguage.googleapis.com/v1beta",
    "xai": "https://api.x.ai/v1",
    "deepgram": "https://api.deepgram.com/v1",
    "elevenlabs": "https://api.elevenlabs.io/v1",
}
MODEL = re.compile(r"[A-Za-z0-9][\w.:/@+-]{0,127}")
MAX_BYTES = 4 * 1024 * 1024


class Failure(RuntimeError):
    def __init__(self, code: str, *, retryable: bool = False) -> None:
        # Only local constants/codes may reach this constructor.
        super().__init__(code)
        self.code, self.retryable = code, retryable


@dataclass(frozen=True, slots=True)
class Connection:
    id: str
    kind: str
    base_url: str
    key: str = field(repr=False)


@dataclass(frozen=True, slots=True)
class Request:
    model: str
    messages: list[dict[str, Any]] = field(repr=False)
    system: str = field(default="", repr=False)
    max_tokens: int = 4096
    schema: dict[str, Any] | None = field(default=None, repr=False)
    tools: list[dict[str, Any]] = field(default_factory=list, repr=False)
    temperature: float | None = None
    #: A long part of the rules that stays the same from one request to the next. Anthropic
    #: is asked to keep it (and ``system``) for five minutes; others read it after ``system``.
    knowledge: str = field(default="", repr=False)
    #: How much an Anthropic model may think: low, medium, high.
    effort: str | None = None


@dataclass(frozen=True, slots=True)
class Usage:
    input_tokens: int | None = None
    output_tokens: int | None = None
    cached_tokens: int | None = None
    #: Input written to the provider's cache, where it is billed at a rate of its own.
    written_tokens: int | None = None


@dataclass(frozen=True, slots=True)
class Answer:
    text: str = field(repr=False)
    tools: list[dict[str, Any]] = field(repr=False)
    usage: Usage
    finish: str | None = None


@dataclass(frozen=True, slots=True)
class Event:
    kind: str
    value: Any = field(repr=False)


class Adapter(Protocol):
    def models(self) -> list[str] | None: ...
    def chat(self, request: Request) -> Answer: ...
    def stream(self, request: Request) -> Iterator[Event]: ...


def base_url(kind: str, value: str = "") -> str:
    if kind not in {*BASES, "openai_compatible"}:
        raise Failure("provider_kind")
    value = value or BASES.get(kind, "")
    try:
        url = urlsplit(value)
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username
            or url.password
            or url.query
            or url.fragment
            or url.port not in (None, 443)
            or "%" in url.netloc
            or ".." in url.path
            or "\\" in value
            or any(ord(c) <= 32 for c in value)
        ):
            raise ValueError
        if kind != "openai_compatible" and value.rstrip("/") != BASES[kind]:
            raise ValueError
    except ValueError:
        raise Failure("provider_url") from None
    return value.rstrip("/")


def public_address(host: str) -> str:
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
        if not addresses or any(
            not address.is_global
            or address.is_multicast
            or address.is_reserved
            or address.is_unspecified
            or getattr(address, "is_site_local", False)
            for address in (ipaddress.ip_address(a) for a in addresses)
        ):
            raise Failure("provider_url_private")
        return str(sorted(addresses)[0])
    except (OSError, ValueError):
        raise Failure("provider_dns") from None


def count(value: Any) -> int | None:
    return value if type(value) is int and 0 <= value <= 10**12 else None


def normalized_usage(kind: str, raw: dict[str, Any]) -> Usage:
    if kind == "gemini":
        output = count(raw.get("candidatesTokenCount"))
        return Usage(
            count(raw.get("promptTokenCount")),
            None if output is None else output + (count(raw.get("thoughtsTokenCount")) or 0),
            count(raw.get("cachedContentTokenCount")),
        )
    if kind == "anthropic":
        tokens = count(raw.get("input_tokens"))
        cached = count(raw.get("cache_read_input_tokens"))
        created = count(raw.get("cache_creation_input_tokens"))
        return Usage(
            None if tokens is None else tokens + (cached or 0) + (created or 0),
            count(raw.get("output_tokens")),
            cached,
            created,
        )
    return Usage(
        count(raw.get("prompt_tokens")),
        count(raw.get("completion_tokens")),
        count((raw.get("prompt_tokens_details") or {}).get("cached_tokens")),
    )


def bounded_lines(response: httpx.Response) -> Iterator[str]:
    """Bound bytes before buffering/decoding, including an unterminated SSE line."""
    pending = b""
    size = 0
    for chunk in response.iter_bytes():
        size += len(chunk)
        if size > MAX_BYTES:
            raise Failure("provider_response_too_large")
        pending += chunk
        while b"\n" in pending:
            line, _, pending = pending.partition(b"\n")
            yield line.rstrip(b"\r").decode("utf-8")
    if pending:
        yield pending.decode("utf-8")


class HttpAdapter:
    def __init__(
        self,
        connection: Connection,
        *,
        transport: httpx.BaseTransport | None = None,
        resolve: Callable[[str], str] = public_address,
    ) -> None:
        self.connection = connection
        self.base = base_url(connection.kind, connection.base_url)
        self.transport, self.resolve = transport, resolve

    def _request(
        self, method: str, suffix: str, body: Any = None, **payload: Any
    ) -> tuple[httpx.Client, httpx.Request]:
        target = httpx.URL(self.base + suffix)
        host = target.host
        address = self.resolve(host)
        pinned = target.copy_with(host=address)
        headers = {"Accept": "application/json", "Host": host}
        kind, key = self.connection.kind, self.connection.key
        if not key:
            raise Failure("credential_missing")
        if kind == "gemini":
            headers["x-goog-api-key"] = key
        elif kind == "anthropic":
            headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
        elif kind == "elevenlabs":
            headers["xi-api-key"] = key
        elif kind == "deepgram":
            headers["Authorization"] = "Token " + key
            if "content" in payload:
                headers["Content-Type"] = "audio/wav"
        else:
            headers["Authorization"] = "Bearer " + key
        client = httpx.Client(
            timeout=httpx.Timeout(120, connect=15),
            follow_redirects=False,
            trust_env=False,
            transport=self.transport,
        )
        return client, client.build_request(
            method, pinned, headers=headers, json=body, extensions={"sni_hostname": host}, **payload
        )

    def _json(self, method: str, suffix: str, body: Any = None, **payload: Any) -> Any:
        client, request = self._request(method, suffix, body, **payload)
        try:
            with client, closing(client.send(request, stream=True)) as response:
                if response.status_code in (404, 405) and method == "GET":
                    return None
                self._status(response.status_code)
                raw = bytearray()
                for part in response.iter_bytes():
                    raw.extend(part)
                    if len(raw) > MAX_BYTES:
                        raise Failure("provider_response_too_large")
                return json.loads(raw)
        except httpx.HTTPError:
            # An uncertain dispatch must never be retried automatically.
            raise Failure("provider_transport") from None
        except (ValueError, TypeError):
            raise Failure("provider_response_invalid") from None

    @staticmethod
    def _status(status: int) -> None:
        if status != 200:
            raise Failure(f"provider_http_{status}", retryable=status in (429, 503))

    def models(self) -> list[str] | None:
        kind = self.connection.kind
        suffix = "/models?pageSize=1000" if kind == "gemini" else "/models"
        result = self._json("GET", suffix)
        if result is None:
            return None
        if not isinstance(result, dict):
            raise Failure("provider_models_invalid")
        items = result.get("models" if kind == "gemini" else "data")
        if not isinstance(items, list):
            raise Failure("provider_models_invalid")
        values = [
            str(row.get("id") or row.get("name") or "").removeprefix("models/")
            for row in items
            if isinstance(row, dict)
        ]
        return list(
            dict.fromkeys(
                value
                for value in values
                if MODEL.fullmatch(value) and self.connection.key not in value
            )
        )[:1000]

    def payload(self, request: Request, *, stream: bool = False) -> tuple[str, dict[str, Any]]:
        if self.connection.kind in {"deepgram", "elevenlabs"}:
            raise Failure("provider_requires_audio")
        if not MODEL.fullmatch(request.model) or not 1 <= request.max_tokens <= 65536:
            raise Failure("request_invalid")
        kind = self.connection.kind
        body: dict[str, Any]
        if request.knowledge and kind != "anthropic":
            request = replace(
                request, system=f"{request.system}\n\n{request.knowledge}".strip(), knowledge=""
            )
        messages = request.messages
        # Text messages and OpenAI function tool calls/results form the normalized protocol.
        if kind == "anthropic":
            converted = []
            for message in messages:
                if message["role"] == "tool":
                    converted.append(
                        {
                            "role": "user",
                            "content": [
                                {
                                    "type": "tool_result",
                                    "tool_use_id": message["tool_call_id"],
                                    "content": message["content"],
                                }
                            ],
                        }
                    )
                elif message.get("tool_calls"):
                    blocks = [
                        {
                            "type": "tool_use",
                            "id": t["id"],
                            "name": t["function"]["name"],
                            "input": json.loads(t["function"]["arguments"]),
                        }
                        for t in message["tool_calls"]
                    ]
                    if message.get("content"):
                        blocks.insert(0, {"type": "text", "text": message["content"]})
                    converted.append({"role": "assistant", "content": blocks})
                else:
                    converted.append(message)
            body = {
                "model": request.model,
                "system": request.system,
                "messages": converted,
                "max_tokens": request.max_tokens,
                "stream": stream,
            }
            if request.knowledge or request.effort:
                keep = {"cache_control": {"type": "ephemeral"}}
                body["system"] = [
                    {"type": "text", "text": part, **keep}
                    for part in (request.system, request.knowledge)
                    if part
                ]
            if request.effort:
                body["thinking"] = {"type": "adaptive"}
                body["output_config"] = {"effort": request.effort}
            if request.schema:
                body["output_config"] = {
                    **body.get("output_config", {}),
                    "format": {"type": "json_schema", "schema": request.schema},
                }
            if request.tools:
                body["tools"] = [
                    {
                        "name": t["name"],
                        "description": t.get("description", ""),
                        "input_schema": t["parameters"],
                    }
                    for t in request.tools
                ]
            suffix = "/messages"
        elif kind == "gemini":
            contents = []
            for message in messages:
                parts: list[dict[str, Any]]
                role = "model" if message["role"] == "assistant" else "user"
                if message["role"] == "tool":
                    parts = [
                        {
                            "functionResponse": {
                                "name": message["name"],
                                "response": {"result": message["content"]},
                            }
                        }
                    ]
                else:
                    parts = [{"text": message.get("content") or ""}]
                    parts += [
                        {
                            "functionCall": {
                                "name": t["function"]["name"],
                                "args": json.loads(t["function"]["arguments"]),
                            }
                        }
                        for t in message.get("tool_calls", [])
                    ]
                contents.append({"role": role, "parts": parts})
            config: dict[str, Any] = {"maxOutputTokens": request.max_tokens}
            if request.schema:
                config.update(
                    responseMimeType="application/json", responseJsonSchema=request.schema
                )
            body = {
                "systemInstruction": {"parts": [{"text": request.system}]},
                "contents": contents,
                "generationConfig": config,
            }
            if request.tools:
                body["tools"] = [{"functionDeclarations": request.tools}]
            suffix = (
                "/models/"
                + quote(request.model, safe="")
                + (":streamGenerateContent?alt=sse" if stream else ":generateContent")
            )
        else:
            body = {
                "model": request.model,
                "messages": (
                    [{"role": "system", "content": request.system}] if request.system else []
                )
                + messages,
                ("max_completion_tokens" if kind == "openai" else "max_tokens"): request.max_tokens,
                "stream": stream,
            }
            if kind == "openai":
                body["store"] = False
            if request.schema:
                body["response_format"] = {
                    "type": "json_schema",
                    "json_schema": {"name": "answer", "strict": True, "schema": request.schema},
                }
            if request.tools:
                body["tools"] = [{"type": "function", "function": t} for t in request.tools]
            if stream:
                body["stream_options"] = {"include_usage": True}
            suffix = "/chat/completions"
        if request.temperature is not None:
            if kind == "gemini":
                body["generationConfig"]["temperature"] = request.temperature
            else:
                body["temperature"] = request.temperature
        return suffix, body

    def normalize(self, data: Any) -> Answer:
        try:
            if self.connection.kind == "gemini":
                candidate = data["candidates"][0]
                parts = candidate.get("content", {}).get("parts", [])
                text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
                tools = [
                    {
                        "id": str(i),
                        "type": "function",
                        "function": {
                            "name": p["functionCall"]["name"],
                            "arguments": json.dumps(p["functionCall"].get("args", {})),
                        },
                    }
                    for i, p in enumerate(parts)
                    if "functionCall" in p
                ]
                usage = data.get("usageMetadata") or {}
                output = count(usage.get("candidatesTokenCount"))
                thoughts = count(usage.get("thoughtsTokenCount"))
                return Answer(
                    text,
                    tools,
                    Usage(
                        count(usage.get("promptTokenCount")),
                        None if output is None else output + (thoughts or 0),
                        count(usage.get("cachedContentTokenCount")),
                    ),
                    candidate.get("finishReason"),
                )
            if self.connection.kind == "anthropic":
                text = "".join(p.get("text", "") for p in data["content"] if p["type"] == "text")
                tools = [
                    {
                        "id": p["id"],
                        "type": "function",
                        "function": {"name": p["name"], "arguments": json.dumps(p["input"])},
                    }
                    for p in data["content"]
                    if p["type"] == "tool_use"
                ]
                usage = data.get("usage") or {}
                tokens = count(usage.get("input_tokens"))
                cached = count(usage.get("cache_read_input_tokens"))
                created = count(usage.get("cache_creation_input_tokens"))
                return Answer(
                    text,
                    tools,
                    Usage(
                        None if tokens is None else tokens + (cached or 0) + (created or 0),
                        count(usage.get("output_tokens")),
                        cached,
                        created,
                    ),
                    data.get("stop_reason"),
                )
            choice = data["choices"][0]
            usage = data.get("usage") or {}
            return Answer(
                choice["message"].get("content") or "",
                choice["message"].get("tool_calls") or [],
                Usage(
                    count(usage.get("prompt_tokens")),
                    count(usage.get("completion_tokens")),
                    count((usage.get("prompt_tokens_details") or {}).get("cached_tokens")),
                ),
                choice.get("finish_reason"),
            )
        except (KeyError, IndexError, TypeError, AttributeError):
            raise Failure("provider_response_invalid") from None

    def chat(self, request: Request) -> Answer:
        suffix, body = self.payload(request)
        return self.normalize(self._json("POST", suffix, body))

    def stream(self, request: Request) -> Iterator[Event]:
        suffix, body = self.payload(request, stream=True)
        client, wire = self._request("POST", suffix, body)
        try:
            with client, closing(client.send(wire, stream=True)) as response:
                self._status(response.status_code)
                for line in bounded_lines(response):
                    if not line.startswith("data:") or line[5:].strip() == "[DONE]":
                        continue
                    data = json.loads(line[5:])
                    if self.connection.kind == "anthropic":
                        if data.get("type") == "error":
                            raise Failure("provider_stream_failed")
                        delta = data.get("delta") or {}
                        if delta.get("text"):
                            yield Event("text", delta["text"])
                        if delta.get("partial_json"):
                            yield Event(
                                "tool_delta",
                                {"index": data.get("index"), "arguments": delta["partial_json"]},
                            )
                        block = data.get("content_block") or {}
                        if block.get("type") == "tool_use":
                            yield Event(
                                "tool_start",
                                {
                                    "index": data.get("index"),
                                    "id": block["id"],
                                    "name": block["name"],
                                },
                            )
                        usage = data.get("usage") or (data.get("message") or {}).get("usage")
                        if usage:
                            yield Event("usage", normalized_usage(self.connection.kind, usage))
                    elif self.connection.kind == "gemini":
                        if data.get("error"):
                            raise Failure("provider_stream_failed")
                        if data.get("candidates"):
                            answer = self.normalize(data)
                            if answer.finish:
                                yield Event("finish", answer.finish)
                            if answer.text:
                                yield Event("text", answer.text)
                            for tool in answer.tools:
                                yield Event("tool", tool)
                        if data.get("usageMetadata"):
                            yield Event(
                                "usage",
                                normalized_usage(self.connection.kind, data["usageMetadata"]),
                            )
                    else:
                        if data.get("error"):
                            raise Failure("provider_stream_failed")
                        for choice in data.get("choices", []):
                            delta = choice.get("delta") or {}
                            if delta.get("content"):
                                yield Event("text", delta["content"])
                            for tool in delta.get("tool_calls", []):
                                yield Event("tool_delta", tool)
                        if data.get("usage"):
                            yield Event(
                                "usage", normalized_usage(self.connection.kind, data["usage"])
                            )
        except httpx.HTTPError:
            raise Failure("provider_transport") from None
        except (ValueError, KeyError, TypeError):
            raise Failure("provider_response_invalid") from None
