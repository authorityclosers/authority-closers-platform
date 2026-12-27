"""Why a website isn't connected yet: its own page, opened once and read for the line.

Add website waits for the site's hello. When none comes, a manager asks, and Sales XRay
opens the page they typed the way a visitor does and looks for three things: the line, the
organisation's key on it, and a content rule (CSP) of the site's own that would stop it.
The same look says which builder made the site, so its steps show by themselves.

The address is a stranger's until proven otherwise:

- https on the usual port only, and only names, never a number;
- every address the name resolves to must be public, and the request goes to one of those
  very addresses (the name can't change its answer in between);
- a redirect is followed only to the same site (with or without ``www.``), checked again;
- at most ``MAX_BYTES``, packed and unpacked, and ``SECONDS`` in all, no cookies, nothing
  sent.

The answer is one of a few words, never the page itself.
"""

from __future__ import annotations

import asyncio
import re
import zlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Final, Literal
from urllib.parse import urljoin, urlsplit

import httpx
from pydantic import BaseModel

from ac_platform.lead_desk import outbound
from ac_platform.lead_desk.store import DeskError
from ac_platform.lead_desk.websites import is_test_host, normalise_host
from ac_platform.partner_events.delivery import public_address, resolve_host

MAX_BYTES: Final[int] = 1_000_000
MAX_TAG: Final[int] = 4000
MAX_METAS: Final[int] = 200
SECONDS: Final[float] = 10.0
MAX_HOPS: Final[int] = 4
USER_AGENT: Final[str] = (
    "Mozilla/5.0 (compatible; SalesXRay-SiteCheck/1; +https://app.salesxray.in)"
)

Resolver = Callable[[str, int], Awaitable[list[str]]]
State = Literal["found", "no_line", "other_key", "blocked", "unreachable"]

_KEY = re.compile(r"sxw_[A-Za-z0-9_-]{20,64}")
_ATTR = re.compile(r"""([a-zA-Z-]{1,40})\s{0,4}=\s{0,4}("[^"]*"|'[^']*'|[^\s"'>]+)""")


class SiteCheck(BaseModel):
    host: str
    state: State
    # The builder the page shows itself to be made with, as the script names it.
    platform: str | None
    # The page loads Google Tag Manager, where a line can wait unpublished.
    tag_manager: bool


@dataclass(frozen=True, slots=True)
class Page:
    html: str
    policies: tuple[str, ...]


def platform_in(html: str) -> str | None:
    """The builder, from what each one writes into every page it makes."""
    text = html.lower()
    generator = next(
        (
            tag.get("content", "")
            for tag in _metas(html)
            if tag.get("name", "").lower() == "generator"
        ),
        "",
    ).lower()
    if "elementor" in generator or "/plugins/elementor" in text:
        return "elementor"
    if "wordpress" in generator or "/wp-content/" in text:
        return "wordpress"
    if "cdn.shopify.com" in text:
        return "shopify"
    if "wix.com" in generator or "static.wixstatic.com" in text or "static.parastorage.com" in text:
        return "wix"
    if "webflow" in generator or "data-wf-site" in text:
        return "webflow"
    if "framer" in generator or "data-framer-" in text:
        return "framer"
    if "squarespace" in generator or "static1.squarespace.com" in text:
        return "squarespace"
    if "hubspot" in generator:
        return "hubspot"
    if "/_next/static/" in text:
        return "nextjs"
    return None


def without_comments(html: str) -> str:
    """Plain searches, never a pattern: a page made to be slow to read costs nothing extra."""
    kept: list[str] = []
    at = 0
    while (start := html.find("<!--", at)) >= 0:
        kept.append(html[at:start])
        end = html.find("-->", start + 4)
        if end < 0:
            return " ".join(kept)
        at = end + 3
    kept.append(html[at:])
    return " ".join(kept)


def _metas(html: str) -> list[dict[str, str]]:
    found: list[dict[str, str]] = []
    lower = html.lower()
    at = 0
    while len(found) < MAX_METAS and (start := lower.find("<meta", at)) >= 0:
        end = lower.find(">", start)
        if end < 0:
            break
        at = end + 1
        if at - start <= MAX_TAG:
            found.append({k.lower(): v.strip("\"'") for k, v in _ATTR.findall(html[start:at])})
    return found


def allows(policy: str, directives: tuple[str, ...], origin: str) -> bool:
    """Whether one content policy lets the page use ``origin`` for the first directive it has."""
    rules: dict[str, list[str]] = {}
    for part in policy.split(";"):
        words = part.split()
        if words:
            rules.setdefault(words[0].lower(), [word.lower() for word in words[1:]])
    sources = next((rules[name] for name in directives if name in rules), None)
    if sources is None:
        return True
    if "'strict-dynamic'" in sources:
        return False  # only scripts the page marked itself: a plain line isn't one
    host = urlsplit(origin).hostname or ""
    for source in sources:
        if source in ("*", "https:"):
            return True
        name = source.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0]
        if name == host or (name.startswith("*.") and host.endswith(name[1:])):
            return True
    return False


def policies_of(page: Page, html: str) -> list[str]:
    """Every content policy of the page: the ones sent with it and the ones written in it."""
    return [
        *page.policies,
        *(
            tag.get("content", "")
            for tag in _metas(html)
            if tag.get("http-equiv", "").lower() == "content-security-policy"
        ),
    ]


def read(page: Page, *, host: str, key: str | None, script_url: str) -> SiteCheck:
    """What the page says about the line."""
    html = without_comments(page.html)
    keys = set(_KEY.findall(html))
    script = urlsplit(script_url)
    origin = f"{script.scheme}://{script.netloc}"
    policies = policies_of(page, html)
    state: State
    if key is not None and key in keys:
        open_ = all(
            allows(policy, ("script-src-elem", "script-src", "default-src"), origin)
            and allows(policy, ("connect-src", "default-src"), origin)
            for policy in policies
        )
        state = "found" if open_ else "blocked"
    elif keys or "/sx.js" in html:
        state = "other_key"
    else:
        state = "no_line"
    return SiteCheck(
        host=host,
        state=state,
        platform=platform_in(html),
        tag_manager="googletagmanager.com/gtm.js" in html or "googletagmanager.com/ns.html" in html,
    )


def _unpacked(raw: bytes, encoding: str) -> bytes | None:
    """The body, never more of it than ``MAX_BYTES``: a few packed KB can hold gigabytes."""
    if encoding in ("", "identity"):
        return raw[:MAX_BYTES]
    if encoding not in ("gzip", "x-gzip", "deflate"):
        return None  # not asked for
    try:
        return zlib.decompressobj(zlib.MAX_WBITS | 32).decompress(raw, MAX_BYTES)
    except zlib.error:
        return None


async def _open(url: str, host: str, client: httpx.AsyncClient, resolve: Resolver) -> Page | None:
    """The page, or None when it can't be opened safely."""
    for _ in range(MAX_HOPS):
        try:
            parts = urlsplit(url)
            port = parts.port
        except ValueError:
            return None
        name = parts.hostname or ""
        if (
            parts.scheme != "https"
            or parts.username
            or parts.password
            or port not in (None, 443)
            or normalise_host(name) != host
        ):
            return None
        try:
            addresses = await resolve(name, 443)
        except (OSError, UnicodeError):
            return None
        if not addresses or not all(public_address(address) for address in addresses):
            return None
        # IPv4 first: the server has no IPv6 way out everywhere.
        address = min(addresses, key=lambda item: ":" in item)
        literal = f"[{address}]" if ":" in address else address
        path = parts.path or "/"
        # The connection goes to the address just checked; the name is still what the
        # certificate must be for.
        request = client.build_request(
            "GET",
            f"https://{literal}{path}{'?' + parts.query if parts.query else ''}",
            headers={
                "Host": name,
                "User-Agent": USER_AGENT,
                "Accept": "text/html",
                "Accept-Encoding": "gzip",
            },
            extensions={"sni_hostname": name},
        )
        answer = await client.send(request, stream=True, follow_redirects=False)
        try:
            if answer.is_redirect:
                try:
                    url = urljoin(url, answer.headers.get("location", ""))
                except ValueError:
                    return None  # "https://[": no address at all
                continue
            if answer.status_code >= 400:
                return None
            raw = bytearray()
            async for chunk in answer.aiter_raw():
                raw.extend(chunk)
                if len(raw) >= MAX_BYTES:
                    break
            body = _unpacked(bytes(raw), answer.headers.get("content-encoding", "").strip().lower())
            if body is None:
                return None
            return Page(
                body.decode("utf-8", "replace"),
                tuple(answer.headers.get_list("content-security-policy")),
            )
        finally:
            await answer.aclose()
    return None


async def _look(
    address: str, client: httpx.AsyncClient | None, resolve: Resolver, seconds: float
) -> tuple[str, Page | None]:
    """The site's host and the page, opened with every rule above; None: it didn't open."""
    host = normalise_host(address)
    if host is None or is_test_host(host):
        raise DeskError(422, "Type the website's address, like yourbusiness.com.")
    text = address.strip()
    text = text if "//" in text else f"https://{text}"
    url = re.sub(r"^http://", "https://", text, flags=re.IGNORECASE)
    page: Page | None
    try:
        async with asyncio.timeout(seconds):
            if client is not None:
                page = await _open(url, host, client, resolve)
            else:
                # Its own connection each time: nothing of one website stays for the next.
                async with httpx.AsyncClient(
                    verify=await outbound.trusted(), timeout=seconds, trust_env=False
                ) as own:
                    page = await _open(url, host, own, resolve)
    except (TimeoutError, httpx.HTTPError, httpx.InvalidURL):
        page = None
    return host, page


async def open_page(
    address: str,
    *,
    client: httpx.AsyncClient | None = None,
    resolve: Resolver = resolve_host,
    seconds: float = 20.0,
) -> tuple[str, Page | None]:
    """A company's own start page for ``ai_replies.website_facts``, under the same rules."""
    return await _look(address, client, resolve, seconds)


async def check(
    address: str,
    *,
    key: str | None,
    script_url: str,
    client: httpx.AsyncClient | None = None,
    resolve: Resolver = resolve_host,
) -> SiteCheck:
    host, page = await _look(address, client, resolve, SECONDS)
    if page is None:
        return SiteCheck(host=host, state="unreachable", platform=None, tag_manager=False)
    return await asyncio.to_thread(read, page, host=host, key=key, script_url=script_url)


__all__ = [
    "Page",
    "SiteCheck",
    "allows",
    "check",
    "open_page",
    "platform_in",
    "policies_of",
    "read",
    "without_comments",
]
