"""The kept-open connection to the companies Lead Desk talks to (22 Dec 2026).

A new HTTP client reads the whole list of trusted certificates, and the process answers
nobody else while it does (up to 0.4 seconds each time on the server). So the list is read
once per process, in a thread, and one client per event loop keeps its connections open from
one request to the next: Meta, WhatsApp and Google are called many times a minute.
"""

from __future__ import annotations

import asyncio
import ssl
from http.cookiejar import CookieJar, DefaultCookiePolicy
from typing import Any, Final
from weakref import WeakKeyDictionary

import httpx

# Idle connections are dropped before the other side drops them.
_LIMITS: Final = httpx.Limits(
    max_connections=100, max_keepalive_connections=20, keepalive_expiry=30
)
_trusted: ssl.SSLContext | None = None
_open: WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient] = WeakKeyDictionary()


async def trusted() -> ssl.SSLContext:
    """The trusted certificates, read once: ``httpx.AsyncClient(verify=await trusted())``."""
    global _trusted
    if _trusted is None:
        found = await asyncio.to_thread(httpx.create_ssl_context)
        _trusted = _trusted or found
    return _trusted


async def shared() -> httpx.AsyncClient:
    """This event loop's kept-open client. Give every request its own ``timeout``, and never
    close it. It keeps no cookies: one organisation's request knows nothing of another's."""
    certificates = await trusted()
    loop = asyncio.get_running_loop()
    client = _open.get(loop)
    if client is None or client.is_closed:
        no_cookies = CookieJar(DefaultCookiePolicy(allowed_domains=()))
        client = httpx.AsyncClient(verify=certificates, limits=_LIMITS, cookies=no_cookies)
        _open[loop] = client
    return client


async def request(
    given: httpx.AsyncClient | None, method: str, url: str, *, seconds: float, **kwargs: Any
) -> httpx.Response:
    """One request on the client a caller brought (with that client's own time limit), else on
    the kept-open one."""
    if given is not None:
        return await given.request(method, url, **kwargs)
    return await (await shared()).request(method, url, timeout=seconds, **kwargs)


__all__ = ["request", "shared", "trusted"]
