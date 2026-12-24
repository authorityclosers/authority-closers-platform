"""Add website's look at a site's own page (lead_desk/website_check.py): the line, the key,
the site's own content rules and its builder; and the addresses it never opens."""

from __future__ import annotations

import asyncio
import gzip
import time
import tracemalloc
from collections.abc import AsyncIterator

import httpx
import pytest

from ac_platform.lead_desk import website_check
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.website_check import Page, SiteCheck, check, platform_in, read

KEY = "sxw_fictionalkeyfictionalkey0001"
SCRIPT = "https://app.sx.example/sx.js"
LINE = f'<script src="{SCRIPT}" data-key="{KEY}" async></script>'
HOST = "fictionalclinic.in"
PUBLIC = "93.184.216.34"


def look(html: str, *policies: str) -> SiteCheck:
    return read(Page(html, policies), host=HOST, key=KEY, script_url=SCRIPT)


def test_the_line_its_key_and_a_line_nobody_sees() -> None:
    assert look(f"<head>{LINE}</head>").state == "found"
    assert look("<head></head>").state == "no_line"
    assert look(f"<head><!-- {LINE} --></head>").state == "no_line"
    assert look(f"<head>{LINE.replace('0001', '0002')}</head>").state == "other_key"
    assert look(f'<head><script src="{SCRIPT}"></script></head>').state == "other_key"
    # The WordPress plugin and Tag Manager write the key their own way: the key is enough.
    assert look(f"<script>s.setAttribute('data-key','{KEY}')</script>").state == "found"


def test_a_sites_own_content_rules_that_stop_the_line() -> None:
    ours = "https://app.sx.example"
    page = f"<head>{LINE}</head>"
    assert look(page, "default-src 'self'").state == "blocked"
    assert look(page, f"script-src 'self' {ours}; connect-src 'self'").state == "blocked"
    assert look(page, f"script-src 'self' {ours}; connect-src 'self' {ours}").state == "found"
    assert look(page, "script-src https:; connect-src *").state == "found"
    assert look(page, "script-src *.sx.example; connect-src *.sx.example").state == "found"
    assert look(page, "script-src 'nonce-a' 'strict-dynamic' https:").state == "blocked"
    assert look(page, "frame-ancestors 'none'").state == "found"
    # Every policy counts, and one written into the page too.
    assert look(page, "frame-ancestors 'none'", "script-src 'self'").state == "blocked"
    inside = '<meta http-equiv="Content-Security-Policy" content="script-src \'self\'">'
    assert look(f"<head>{inside}{LINE}</head>").state == "blocked"


@pytest.mark.parametrize(
    ("html", "builder"),
    [
        ('<meta name="generator" content="WordPress 6.9">', "wordpress"),
        ('<link href="/wp-content/plugins/elementor/a.css">', "elementor"),
        ('<script src="https://cdn.shopify.com/s/a.js"></script>', "shopify"),
        ('<meta name="generator" content="Wix.com Website Builder">', "wix"),
        ('<html data-wf-site="abc">', "webflow"),
        ('<div data-framer-hydrate-v2="{}">', "framer"),
        ('<script src="/_next/static/chunks/a.js"></script>', "nextjs"),
        ("<p>Plain</p>", None),
    ],
)
def test_the_builder_from_the_page_itself(html: str, builder: str | None) -> None:
    assert platform_in(html) == builder


def test_a_page_made_to_be_slow_is_read_quickly() -> None:
    started = time.monotonic()
    for piece in ("<!--", "<meta ", "a" * 50 + " ", "<meta a=", "sxw_"):
        look(piece * (website_check.MAX_BYTES // len(piece)))
    assert time.monotonic() - started < 5


class Sent(httpx.AsyncByteStream):
    """A body as it comes over the wire: packed as it was sent, a piece at a time."""

    def __init__(self, body: bytes) -> None:
        self.body = body

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for at in range(0, len(self.body), 65536):
            yield self.body[at : at + 65536]


def _run(
    address: str,
    answer: httpx.Response | dict[str, httpx.Response],
    resolved: list[str] | None = None,
) -> tuple[SiteCheck, list[httpx.Request]]:
    asked: list[httpx.Request] = []

    def reply(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        said = answer[request.headers["host"]] if isinstance(answer, dict) else answer
        body = said.stream if isinstance(said.stream, Sent) else Sent(said.content)
        return httpx.Response(said.status_code, headers=said.headers, stream=body)

    async def resolve(host: str, port: int) -> list[str]:
        return [PUBLIC] if resolved is None else resolved

    async def go() -> SiteCheck:
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            return await check(address, key=KEY, script_url=SCRIPT, client=client, resolve=resolve)

    return asyncio.run(go()), asked


def test_it_connects_to_the_very_address_it_checked() -> None:
    found, (request,) = _run(f"http://{HOST}/offer", httpx.Response(200, html=LINE))
    assert (found.state, found.host) == ("found", HOST)
    assert str(request.url) == f"https://{PUBLIC}/offer"
    assert request.headers["host"] == HOST
    assert request.extensions["sni_hostname"] == HOST
    assert "cookie" not in request.headers


@pytest.mark.parametrize(
    "resolved",
    [["127.0.0.1"], ["10.0.0.4"], ["169.254.169.254"], [PUBLIC, "192.168.1.1"], ["::1"], []],
)
def test_a_name_that_leads_inside_is_never_opened(resolved: list[str]) -> None:
    found, asked = _run(HOST, httpx.Response(200, html=LINE), resolved)
    assert (found.state, asked) == ("unreachable", [])


def test_a_redirect_only_to_the_same_site() -> None:
    www = {"location": f"https://www.{HOST}/"}
    found, asked = _run(
        HOST,
        {
            HOST: httpx.Response(301, headers=www),
            f"www.{HOST}": httpx.Response(200, html=LINE),
        },
    )
    assert (found.state, len(asked)) == ("found", 2)
    for elsewhere in (
        "https://other.example.com/",
        f"http://{HOST}/",
        f"https://{HOST}:8443/",
        "https://127.0.0.1/",
        f"https://a:b@{HOST}/",
    ):
        found, asked = _run(HOST, httpx.Response(302, headers={"location": elsewhere}))
        assert (found.state, len(asked)) == ("unreachable", 1), elsewhere
    # Round and round: a few times, then no.
    found, asked = _run(HOST, httpx.Response(302, headers={"location": f"https://{HOST}/"}))
    assert (found.state, len(asked)) == ("unreachable", website_check.MAX_HOPS)


def test_an_error_page_and_an_address_that_is_no_site() -> None:
    assert _run(HOST, httpx.Response(503, html=LINE))[0].state == "unreachable"
    for typed in ("localhost", "127.0.0.1", "10.0.0.4", "javascript:alert(1)", "not a site"):
        with pytest.raises(DeskError):
            _run(typed, httpx.Response(200, html=LINE))


def test_a_packed_page_is_unpacked_only_so_far() -> None:
    def packed(body: bytes, encoding: str) -> httpx.Response:
        return httpx.Response(200, headers={"content-encoding": encoding}, stream=Sent(body))

    page = gzip.compress(LINE.encode())
    assert _run(HOST, packed(page, "gzip"))[0].state == "found"
    # A few KB that would be 100 MB, once and packed twice.
    once = gzip.compress(LINE.encode() + b" " * 100_000_000)
    twice = gzip.compress(once)
    for answer, state in (
        (packed(once, "gzip"), "found"),
        (packed(twice, "gzip, gzip"), "unreachable"),
        (packed(b"not packed", "gzip"), "unreachable"),
    ):
        tracemalloc.start()
        found = _run(HOST, answer)[0].state
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        assert (found, peak < 20_000_000) == (state, True), peak


def test_a_redirect_that_is_no_address() -> None:
    for broken in ("https://[", "//[x", "https://fictionalclinic.in:port/"):
        found, asked = _run(HOST, httpx.Response(302, headers={"location": broken}))
        assert (found.state, len(asked)) == ("unreachable", 1), broken
