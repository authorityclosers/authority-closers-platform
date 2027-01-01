"""Opening an address a company gave for its products: a page, a list, a picture.

The rules of ``website_check``: https on the usual port, names only, every address the name
stands for is public and the request goes to one of those very addresses, a redirect is looked
at again from the start, at most so many bytes and seconds, no cookies, nothing sent. A picture
may lie at another name than the website (most shops keep them so), under the same rules."""

from __future__ import annotations

import asyncio
import zlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Final
from urllib.parse import urljoin, urlsplit

import httpx

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.websites import normalise_host
from ac_platform.partner_events.delivery import public_address, resolve_host

Resolver = Callable[[str, int], Awaitable[list[str]]]
MAX_HOPS: Final = 4
PAGE_BYTES: Final = 3_000_000
PICTURE_BYTES: Final = 8_000_000
USER_AGENT: Final = "Mozilla/5.0 (compatible; SalesXRay-Products/1; +https://app.salesxray.in)"


@dataclass(frozen=True, slots=True)
class Got:
    url: str
    data: bytes
    content_type: str
    cut: bool = False

    @property
    def text(self) -> str:
        return self.data.decode("utf-8", "replace")


@dataclass(slots=True)
class Opener:
    """One look around: the same client, resolver and rules for each address."""

    client: httpx.AsyncClient
    resolve: Resolver = resolve_host

    async def get(
        self, url: str, *, limit: int = PAGE_BYTES, seconds: float = 12.0, accept: str = "text/html"
    ) -> Got | None:
        try:
            async with asyncio.timeout(seconds):
                return await self._get(url, limit, accept)
        except (TimeoutError, httpx.HTTPError, httpx.InvalidURL, ValueError):
            return None

    async def _get(self, url: str, limit: int, accept: str) -> Got | None:
        for _ in range(MAX_HOPS):
            parts = urlsplit(url)
            name = parts.hostname or ""
            if (
                parts.scheme != "https"
                or parts.username
                or parts.password
                or parts.port not in (None, 443)
                or normalise_host(name) is None
            ):
                return None
            try:
                addresses = await self.resolve(name, 443)
            except (OSError, UnicodeError):
                return None
            if not addresses or not all(public_address(one) for one in addresses):
                return None
            address = min(addresses, key=lambda item: ":" in item)
            literal = f"[{address}]" if ":" in address else address
            request = self.client.build_request(
                "GET",
                f"https://{literal}{parts.path or '/'}{'?' + parts.query if parts.query else ''}",
                headers={
                    "Host": name,
                    "User-Agent": USER_AGENT,
                    "Accept": accept,
                    "Accept-Encoding": "gzip",
                },
                extensions={"sni_hostname": name},
            )
            answer = await self.client.send(request, stream=True, follow_redirects=False)
            try:
                if answer.is_redirect:
                    url = urljoin(url, answer.headers.get("location", ""))
                    continue
                if answer.status_code >= 400:
                    return None
                raw, cut = bytearray(), False
                async for chunk in answer.aiter_raw():
                    raw += chunk
                    if len(raw) > limit:
                        cut = True
                        break
                data = _unpacked(bytes(raw), answer.headers.get("content-encoding", ""), limit)
                if data is None:
                    return None
                kind = answer.headers.get("content-type", "").split(";")[0].strip().lower()
                return Got(url, data[:limit], kind, cut or len(data) > limit)
            finally:
                await answer.aclose()
        return None


def _unpacked(raw: bytes, encoding: str, limit: int) -> bytes | None:
    if encoding.strip().lower() in ("", "identity"):
        return raw
    if encoding.strip().lower() not in ("gzip", "x-gzip"):
        return None
    try:
        return zlib.decompressobj(16 + zlib.MAX_WBITS).decompress(raw, limit + 1)
    except zlib.error:
        return None


async def opener(client: httpx.AsyncClient | None = None) -> httpx.AsyncClient:
    """The client for one look; the caller closes it unless it brought its own."""
    return client or httpx.AsyncClient(
        verify=await outbound.trusted(), timeout=12.0, trust_env=False
    )
