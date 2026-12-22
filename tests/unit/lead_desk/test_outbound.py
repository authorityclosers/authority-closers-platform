"""One kept-open connection to Meta, WhatsApp and Google (22 Dec 2026): the certificates are
read once per process, a second request reuses the client, and nothing is shared but the wire."""

import ast
import asyncio
import ssl
from pathlib import Path
from typing import Any

import httpx
import pytest

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.connectors import google_ads_api, google_files, meta
from ac_platform.lead_desk.social import graph
from ac_platform.lead_desk.whatsapp import cloud


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """httpx with its network replaced: counts the clients and certificate lists made."""
    seen: dict[str, Any] = {"clients": 0, "certificates": 0, "requests": []}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["requests"].append(request)
        return httpx.Response(200, json={"data": []}, headers={"Set-Cookie": "who=one"})

    class Client(httpx.AsyncClient):
        def __init__(self, **options: Any) -> None:
            seen["clients"] += 1
            options.pop("verify", None)
            super().__init__(transport=httpx.MockTransport(handler), **options)

    def certificates() -> ssl.SSLContext:
        seen["certificates"] += 1
        return ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)

    monkeypatch.setattr(httpx, "AsyncClient", Client)
    monkeypatch.setattr(httpx, "create_ssl_context", certificates)
    monkeypatch.setattr(outbound, "_trusted", None)
    return seen


class Settings:
    graph = "https://graph.example.test/v1"


def test_every_provider_call_goes_over_the_one_kept_open_client(wire: dict[str, Any]) -> None:
    config: Any = Settings()
    one, two, three = "a", "b", "c"

    async def calls() -> None:
        for _ in range(3):
            await meta.Graph(config)._call("GET", "me", access_token=one)
            await graph.Graph(config)._call("GET", "me", token=two)
            await cloud.Cloud(config)._call("GET", "me", token=three)
            await google_ads_api.Ads(config)._send("GET", "https://ads.example.test/")
            await google_files.Files(config)._send("GET", "https://files.example.test/")
        assert not (await outbound.shared()).is_closed

    asyncio.run(calls())
    assert (wire["clients"], wire["certificates"], len(wire["requests"])) == (1, 1, 15)
    # An answer's cookie is never kept, so no request carries anything of the one before.
    assert not any("cookie" in request.headers for request in wire["requests"])
    # A new event loop has a client of its own; the certificates are not read again.
    asyncio.run(calls())
    assert (wire["clients"], wire["certificates"]) == (2, 1)


def test_a_client_the_caller_brings_is_used_as_it_is(wire: dict[str, Any]) -> None:
    async def call() -> None:
        async with httpx.AsyncClient(timeout=3) as mine:
            await meta.Graph(Settings(), mine)._call("GET", "me")  # type: ignore[arg-type]

    asyncio.run(call())
    assert (wire["clients"], wire["certificates"]) == (1, 0)
    [request] = wire["requests"]
    assert request.extensions["timeout"]["read"] == 3


def test_every_client_uses_the_certificates_read_once() -> None:
    """A client made without them reads the whole list again while nobody else is answered."""
    package = Path(outbound.__file__).parents[1]
    without = []
    for part in ("lead_desk", "http"):
        for file in sorted((package / part).rglob("*.py")):
            for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
                if (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Attribute)
                    and node.func.attr == "AsyncClient"
                    and not {"verify", "transport"} & {word.arg for word in node.keywords}
                ):
                    without.append(f"{file.relative_to(package)}:{node.lineno}")
    assert without == []
