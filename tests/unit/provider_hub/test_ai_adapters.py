"""Synthetic HTTP fixtures only: no provider credentials or external network."""

from __future__ import annotations

import json
import socket
from dataclasses import replace
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from ac_platform.integrations import sealed
from ac_platform.integrations.errors import IntegrationError
from ac_platform.provider_hub import envelope
from ac_platform.provider_hub.adapters import (
    Answer,
    Connection,
    Failure,
    HttpAdapter,
    Request,
    Usage,
    base_url,
    public_address,
)
from ac_platform.provider_hub.control import binding, receipt, valid_receipt
from ac_platform.provider_hub.routing import Router, Target, estimate

KEY = "fictional-provider-credential-7890"
MASTER = sealed.SealKey(b"a" * 32, "a" * 16)


def connection(kind: str) -> Connection:
    return Connection(
        "test", kind, "https://example.invalid/v1" if kind == "openai_compatible" else "", KEY
    )


def document(kind: str) -> dict:
    if kind == "gemini":
        return {
            "candidates": [{"content": {"parts": [{"text": "OK"}]}, "finishReason": "STOP"}],
            "usageMetadata": {
                "promptTokenCount": 12,
                "candidatesTokenCount": 4,
                "thoughtsTokenCount": 3,
            },
        }
    if kind == "anthropic":
        return {
            "content": [{"type": "text", "text": "OK"}],
            "stop_reason": "end_turn",
            "usage": {"input_tokens": 12, "output_tokens": 7},
        }
    return {
        "choices": [{"message": {"content": "OK"}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 12, "completion_tokens": 7},
    }


@pytest.mark.parametrize("kind", ["anthropic", "openai", "gemini", "xai", "openai_compatible"])
def test_adapters_chat_discovery_schema_and_secret_safe_errors(
    kind: str, caplog: pytest.LogCaptureFixture
) -> None:
    seen = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert KEY not in str(request.url)
        assert request.url.host == "93.184.216.34"
        if request.method == "GET":
            return httpx.Response(
                200,
                json={"models": [{"name": "models/m-one"}]}
                if kind == "gemini"
                else {"data": [{"id": "m-one"}]},
            )
        payload = json.loads(request.content)
        assert KEY not in str(payload)
        return httpx.Response(200, json=document(kind))

    adapter = HttpAdapter(
        connection(kind), transport=httpx.MockTransport(handle), resolve=lambda _: "93.184.216.34"
    )
    assert adapter.models() == ["m-one"]
    answer = adapter.chat(
        Request(
            "m-one",
            [{"role": "user", "content": "hello"}],
            system="system",
            schema={"type": "object"},
        )
    )
    assert answer.text == "OK" and answer.usage == Usage(12, 7, None)
    assert all(r.extensions["sni_hostname"] == r.headers["host"] for r in seen)
    assert KEY not in repr(connection(kind)) and KEY not in repr(answer)
    for status in (301, 401, 402, 429, 503):
        adapter.transport = httpx.MockTransport(
            lambda _, status=status: httpx.Response(status, text=KEY)
        )
        with pytest.raises(Failure) as failed:
            adapter.chat(Request("m-one", [{"role": "user", "content": "hello"}]))
        assert KEY not in str(failed.value)
    assert KEY not in caplog.text


@pytest.mark.parametrize("kind", ["anthropic", "openai", "gemini", "xai", "openai_compatible"])
def test_tools_are_normalized(kind: str) -> None:
    adapter = HttpAdapter(connection(kind))
    _, payload = adapter.payload(
        Request(
            "m-one",
            [{"role": "user", "content": "look"}],
            tools=[{"name": "lookup", "description": "Lookup", "parameters": {"type": "object"}}],
        )
    )
    assert "tools" in payload
    if kind == "gemini":
        result = {
            "candidates": [
                {"content": {"parts": [{"functionCall": {"name": "lookup", "args": {"x": 1}}}]}}
            ]
        }
    elif kind == "anthropic":
        result = {"content": [{"type": "tool_use", "id": "t", "name": "lookup", "input": {"x": 1}}]}
    else:
        result = {
            "choices": [
                {
                    "message": {
                        "tool_calls": [
                            {
                                "id": "t",
                                "type": "function",
                                "function": {"name": "lookup", "arguments": '{"x":1}'},
                            }
                        ]
                    }
                }
            ]
        }
    assert adapter.normalize(result).tools[0]["function"]["name"] == "lookup"


@pytest.mark.parametrize("kind", ["anthropic", "openai", "gemini", "xai", "openai_compatible"])
def test_real_sse_text_and_error_handling(kind: str) -> None:
    if kind == "anthropic":
        chunk = {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "OK"}}
    elif kind == "gemini":
        chunk = document(kind)
    else:
        chunk = {"choices": [{"delta": {"content": "OK"}}]}
    adapter = HttpAdapter(
        connection(kind),
        resolve=lambda _: "93.184.216.34",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                200, content=("data: " + json.dumps(chunk) + "\n\ndata: [DONE]\n\n").encode()
            )
        ),
    )
    events = list(adapter.stream(Request("m-one", [{"role": "user", "content": "hi"}])))
    assert any(e.kind == "text" and e.value == "OK" for e in events)
    adapter.transport = httpx.MockTransport(
        lambda _: httpx.Response(200, content=b"data: invalid\n")
    )
    with pytest.raises(Failure, match="provider_response_invalid"):
        list(adapter.stream(Request("m-one", [])))


@pytest.mark.parametrize(
    "value",
    [
        "http://example.com",
        "https://user:pass@example.com",
        "https://example.com?key=abc",
        "https://example.com#x",
        "https://example.com:444/v1",
        "https://example.com/../v1",
        "https://example.com\\@127.0.0.1",
        "https://%31%32%37.0.0.1",
    ],
)
def test_unsafe_custom_url_rejected(value: str) -> None:
    with pytest.raises(Failure):
        base_url("openai_compatible", value)


@pytest.mark.parametrize(
    "address",
    ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fe80::1", "224.0.0.1"],
)
def test_private_dns_and_mixed_dns_rejected(address: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *a, **k: [(2, 1, 6, "", ("93.184.216.34", 443)), (2, 1, 6, "", (address, 443))],
    )
    with pytest.raises(Failure, match="provider_url_private"):
        public_address("example.invalid")


def test_envelope_roundtrip_unique_data_keys_and_binding() -> None:
    row = SimpleNamespace(
        id=uuid4(), tenant_id=uuid4(), purpose="provider_key", seal_key_id=MASTER.key_id
    )
    row.sealed = envelope.seal(
        MASTER, secret_id=row.id, tenant_id=row.tenant_id, environment="staging", value=KEY
    )
    assert KEY not in row.sealed
    assert envelope.unseal(MASTER, row, "staging").decode() == KEY
    other = envelope.seal(
        MASTER, secret_id=row.id, tenant_id=row.tenant_id, environment="staging", value=KEY
    )
    assert other != row.sealed
    for name, value in [("id", uuid4()), ("tenant_id", uuid4()), ("purpose", "partner_key")]:
        changed = SimpleNamespace(**{**vars(row), name: value})
        with pytest.raises(IntegrationError):
            envelope.unseal(MASTER, changed, "staging")
    with pytest.raises(IntegrationError):
        envelope.unseal(MASTER, row, "production")
    row.sealed = sealed.seal(
        MASTER,
        secret_id=row.id,
        tenant_id=row.tenant_id,
        purpose="provider_key",
        value=KEY.encode(),
    )
    assert envelope.unseal(MASTER, row, "staging").decode() == KEY


def test_receipt_binds_actor_provider_url_model_and_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("time.time", lambda: 100)
    actor, c = uuid4(), connection("openai")
    value = receipt(MASTER, actor, c, "m", 200)
    assert KEY not in value and valid_receipt(value, MASTER, actor, c, "m")
    for changed in [
        replace(c, key="changed-key"),
        replace(c, base_url="https://evil.invalid"),
        replace(c, kind="xai"),
        replace(c, id="different"),
    ]:
        assert not valid_receipt(value, MASTER, actor, changed, "m")
    assert not valid_receipt(value, MASTER, uuid4(), c, "m")
    assert not valid_receipt(value, MASTER, actor, c, "other-model")
    monkeypatch.setattr("time.time", lambda: 201)
    assert not valid_receipt(value, MASTER, actor, c, "m")


def test_connection_label_cannot_overwrite_other_builtin() -> None:
    with pytest.raises(Failure):
        binding({"provider": "gemini", "kind": "openai", "key": KEY})


def test_router_fallback_ledger_and_unknown_cost() -> None:
    attempts, outcomes = [], []

    def begin(feature: str, target: Target, revision: int) -> int:
        attempts.append((feature, target.model, revision))
        return len(attempts)

    def finish(*args: object) -> None:
        outcomes.append(args)

    class Fake:
        def __init__(self, c: Connection) -> None:
            self.c = c

        def chat(self, request: Request) -> Answer:
            if self.c.id == "first":
                raise Failure("provider_http_429", retryable=True)
            return Answer("done", [], Usage(1000, 200))

    targets = [
        Target(replace(connection("openai"), id=name), "model", Decimal("2"), Decimal("4"))
        for name in ("first", "second")
    ]
    router = Router(Fake, begin, finish)
    result = router.chat("lead_desk_ai", Request("ignored", []), targets, revision=4)
    assert result.text == "done" and len(attempts) == 2
    assert outcomes[0][1] == "provider_http_429" and outcomes[1][1] == "succeeded"
    assert outcomes[1][3] == Decimal("0.0028")
    assert estimate(Usage(None, 10), targets[0]) is None
    assert estimate(Usage(10, 10, 4), targets[0]) is None
    assert estimate(Usage(10, 10), replace(targets[0], input_rate=None)) is None
    with pytest.raises(Failure, match="route_requires_new_approved_plan"):
        router.chat("call_facts", Request("model", []), targets, revision=4)


def test_router_never_retries_uncertain_dispatch() -> None:
    seen = []

    class Fake:
        def __init__(self, c: Connection) -> None:
            seen.append(c.id)

        def chat(self, request: Request) -> Answer:
            raise Failure("provider_transport")

    router = Router(Fake, lambda *a: 1, lambda *a: None)
    with pytest.raises(Failure, match="provider_transport"):
        router.chat(
            "call_data.fast",
            Request("model", []),
            [Target(connection("openai"), "m")] * 2,
            revision=1,
        )
    assert len(seen) == 1


def test_model_discovery_cannot_reflect_a_provider_echoed_credential() -> None:
    adapter = HttpAdapter(
        connection("openai"),
        resolve=lambda _: "93.184.216.34",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                200, json={"data": [{"id": KEY}, {"id": "prefix-" + KEY}, {"id": "real-model"}]}
            )
        ),
    )
    assert adapter.models() == ["real-model"]


def test_model_discovery_not_supported_allows_manual_but_invalid_json_does_not() -> None:
    adapter = HttpAdapter(
        connection("openai"),
        resolve=lambda _: "93.184.216.34",
        transport=httpx.MockTransport(lambda _: httpx.Response(404)),
    )
    assert adapter.models() is None
    adapter.transport = httpx.MockTransport(lambda _: httpx.Response(200, text="invalid"))
    with pytest.raises(Failure, match="provider_response_invalid"):
        adapter.models()


def test_stream_bounds_unterminated_lines_before_decoder_buffering(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("ac_platform.provider_hub.adapters.MAX_BYTES", 32)
    adapter = HttpAdapter(
        connection("openai"),
        resolve=lambda _: "93.184.216.34",
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, content=b"data: " + b"x" * 100)
        ),
    )
    with pytest.raises(Failure, match="provider_response_too_large"):
        list(adapter.stream(Request("m-one", [])))
