"""Does each tag of a website work? What the site's own visits say, and one look at its page.

Two kinds of proof, never mixed up:

- **A visit.** The website line says which tags really run on the page it is on (their kind
  and public ID) and which were just told of a lead. ``note`` keeps, per site and kind, when
  each thing last happened: in the website source's config, beside the IDs.
- **A look.** ``look`` opens the site's public page once (``website_check``, under its rules)
  and names the tags written into it. A Tag Manager container is a public file at Google, so
  the tags inside it are read the same way: one on the page and again inside the container
  counts everything twice. Google answers for a container, and Microsoft for a Clarity
  project, that doesn't exist; nobody says so for the other IDs, so neither do we.

What a platform counted in the end only its own screens can show. Nothing of a visitor is
kept: no id, no address, only kinds, public IDs and times.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, Final, Literal
from urllib.parse import urljoin

import httpx
from pydantic import BaseModel
from sqlalchemy import select

from ac_platform.lead_desk import outbound, website_check
from ac_platform.lead_desk.models import LeadSite, LeadSource
from ac_platform.lead_desk.store import utcnow
from ac_platform.lead_desk.websites import (
    MAX_SITES,
    TAG_NAMES,
    TAG_SHAPES,
    TagNews,
    _source_for,
    read_visit,
)
from ac_platform.partner_events.delivery import resolve_host

Kind = Literal["gtm", "meta", "ga4", "ads", "clarity", "linkedin"]
KINDS: Final[tuple[Kind, ...]] = ("gtm", "meta", "ga4", "ads", "clarity", "linkedin")
FIELDS: Final[dict[str, str]] = {kind: field for field, kind in TAG_NAMES.items()}
STATES: Final[frozenset[str]] = frozenset({"ours", "own", "waits", "blocked"})
# The same news of a site is written again only after this long; the owner's own test visit
# (``c``) and a lead are written sooner.
EVERY_S: Final[int] = 10 * 60
SOON_S: Final[int] = 15
MANAGER_BYTES: Final[int] = 3_000_000
MANAGER_SECONDS: Final[float] = 8.0


# ----- a visit ---------------------------------------------------------------------------


def _shaped(kind: str, value: object) -> str | None:
    shape = TAG_SHAPES[FIELDS[kind]][0]
    return value if isinstance(value, str) and shape.fullmatch(value) else None


def visit_news(body: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    """What a page said of its tags, each part checked; anything else is dropped."""
    given = body.get("tg")
    if not isinstance(given, Mapping):
        return {}
    told = body.get("ev")
    heard = {item for item in told[:10] if isinstance(item, str)} if isinstance(told, list) else ()
    found: dict[str, dict[str, Any]] = {}
    for kind in KINDS:
        item = given.get(kind)
        state = item.get("s") if isinstance(item, Mapping) else None
        if not isinstance(item, Mapping) or not isinstance(state, str) or state not in STATES:
            continue
        found[kind] = {
            "state": state,
            "id": _shaped(kind, item.get("id")),
            "twice": item.get("x") == 2,
            "lead": kind in heard and state in ("ours", "own"),
        }
    return found


def _kept(config: Mapping[str, Any] | None) -> dict[str, Any]:
    seen = ((config or {}).get("website") or {}).get("seen")
    return dict(seen) if isinstance(seen, Mapping) else {}


def _fresh(kept: Mapping[str, Any], news: Mapping[str, dict[str, Any]], now: int, s: int) -> bool:
    """Whether everything the page said is already written, a moment ago."""
    for kind, item in news.items():
        mine = kept.get(kind)
        mine = mine if isinstance(mine, Mapping) else {}
        at, led = mine.get(item["state"]), mine.get("lead")
        if (
            not isinstance(at, int)
            or now - at >= s
            or bool(mine.get("twice")) != item["twice"]
            or (item["id"] is not None and mine.get("id") != item["id"])
            or (item["lead"] and (not isinstance(led, int) or now - led >= SOON_S))
        ):
            return False
    return True


def _with(kept: Mapping[str, Any], news: Mapping[str, dict[str, Any]], now: int) -> dict[str, Any]:
    out = {kind: dict(item) for kind, item in kept.items() if isinstance(item, Mapping)}
    for kind, item in news.items():
        mine = out.get(kind, {})
        if item["id"] is not None and mine.get("id") not in (None, item["id"]):
            mine = {}  # another ID now: what the old one did says nothing about it
        mine[item["state"]] = now
        if item["id"] is not None:
            mine["id"] = item["id"]
        if item["lead"]:
            mine["lead"] = now
        if item["twice"]:
            mine["twice"] = True
        else:
            mine.pop("twice", None)
        out[kind] = mine
    return out


async def note(db: Any, body: Mapping[str, Any], origin: str | None) -> bool:
    """A page said which of its tags run. True: written down."""
    visit = read_visit(body, origin)
    news = visit_news(body)
    if not news:
        return False
    source = await _source_for(db, visit.key)
    status = await db.scalar(
        select(LeadSite.status).where(
            LeadSite.tenant_id == source.tenant_id, LeadSite.host == visit.host
        )
    )
    if status != "active":
        return False
    now = int(utcnow().timestamp())
    wait = SOON_S if body.get("c") == 1 else EVERY_S
    mine = _kept(source.config).get(visit.host) or {}
    if _fresh(mine, news, now, wait):
        return False
    # Many visitors at once: one writes, the others go on their way. A lead's own news waits its
    # turn, for the lead itself holds the source at that very moment.
    urgent = body.get("c") == 1 or any(item["lead"] for item in news.values())
    held: LeadSource | None = await db.scalar(
        select(LeadSource)
        .where(LeadSource.id == source.id)
        .with_for_update(skip_locked=not urgent)
        .execution_options(populate_existing=True)
    )
    if held is None:
        return False
    sites = _kept(held.config)
    mine = sites.get(visit.host) or {}
    if _fresh(mine, news, now, wait) or (visit.host not in sites and len(sites) >= 2 * MAX_SITES):
        return False
    website = dict((held.config or {})["website"])
    website["seen"] = {**sites, visit.host: _with(mine, news, now)}
    held.config = {**(held.config or {}), "website": website}
    await db.flush()
    return True


def _time(value: object) -> datetime | None:
    return datetime.fromtimestamp(value, UTC) if isinstance(value, int) else None


def news_of(config: Mapping[str, Any] | None, host: str) -> dict[str, TagNews]:
    """What this site's visits last said, one entry per kind that said anything."""
    kept = _kept(config).get(host)
    found: dict[str, TagNews] = {}
    for kind in KINDS:
        mine = kept.get(kind) if isinstance(kept, Mapping) else None
        if not isinstance(mine, Mapping):
            continue
        times = {state: mine[state] for state in STATES if isinstance(mine.get(state), int)}
        if not times:
            continue
        # At the same second, a tag that ran says more than one that didn't.
        state = max(times, key=lambda name: (times[name], name in ("ours", "own")))
        ran = [times[name] for name in ("ours", "own") if name in times]
        found[kind] = TagNews(
            state=state,
            at=_time(times[state]),
            tag_id=_shaped(kind, mine.get("id")),
            loaded_at=_time(max(ran)) if ran else None,
            lead_at=_time(mine.get("lead")),
            twice=mine.get("twice") is True,
        )
    return found


# ----- a look ----------------------------------------------------------------------------


class FoundTag(BaseModel):
    kind: Kind
    tag_id: str
    # Written into the page, or carried by its Tag Manager container.
    place: Literal["page", "manager"]


class TagLook(BaseModel):
    """One look at a site's page: the line, and each tag written there or in its container."""

    host: str
    # The page that was read; None when none opened.
    page: str | None
    state: website_check.State
    tag_manager: bool
    platform: str | None
    found: tuple[FoundTag, ...]
    # Tags the site's own content rules stop.
    blocked: tuple[Kind, ...]
    # Entered IDs that Google or Microsoft doesn't know (only these two say so).
    unknown: tuple[Kind, ...]
    looked_at: datetime


_Q = r"""["']"""
# Each one starts at a fixed word and has bounded gaps: a page made to be slow costs nothing.
_WRITTEN: Final[dict[Kind, tuple[re.Pattern[str], ...]]] = {
    "gtm": (re.compile(rf"(?:id=|{_Q})(GTM-[A-Z0-9]{{4,12}})\b"),),
    "ga4": (re.compile(rf"(?:id=|{_Q})(G-[A-Z0-9]{{6,14}})\b"),),
    "ads": (re.compile(rf"(?:id=|{_Q})(AW-[0-9]{{8,12}})\b"),),
    "meta": (
        re.compile(rf"fbq\(\s{{0,9}}{_Q}init{_Q}\s{{0,9}},\s{{0,9}}{_Q}([1-9][0-9]{{12,16}})\b"),
        re.compile(r"facebook\.com/tr\?id=([1-9][0-9]{12,16})\b"),
    ),
    "clarity": (
        re.compile(r"clarity\.ms/tag/([a-z0-9]{6,32})\b"),
        re.compile(
            rf"{_Q}clarity{_Q}\s{{0,9}},\s{{0,9}}{_Q}script{_Q}\s{{0,9}},\s{{0,9}}"
            rf"{_Q}([a-z0-9]{{6,32}}){_Q}"
        ),
    ),
    "linkedin": (
        re.compile(rf"_linkedin_partner_id\s{{0,9}}=\s{{0,9}}{_Q}([1-9][0-9]{{3,9}}){_Q}"),
    ),
}
# How Google's container names the IDs its ready-made tags use.
_CARRIED: Final[dict[Kind, tuple[re.Pattern[str], ...]]] = {
    "meta": (re.compile(rf"vtp_pixelIds?{_Q}\s{{0,9}}:\s{{0,9}}{_Q}([1-9][0-9]{{12,16}})\b"),),
    # LinkedIn's tag has a "conversionId" too: only the one of Google's own tag counts.
    "ads": (re.compile(rf"__awct{_Q}[^}}]{{0,600}}?vtp_conversionId{_Q}:{_Q}([0-9]{{8,12}}){_Q}"),),
    "linkedin": (re.compile(rf"vtp_partnerId{_Q}\s{{0,9}}:\s{{0,9}}{_Q}([1-9][0-9]{{3,9}}){_Q}"),),
}
_ESCAPED: Final[re.Pattern[str]] = re.compile(r"""\\(?:x22|u0022|x27|u0027|["'])""")
_SCRIPTS: Final[dict[Kind, str]] = {
    "gtm": "https://www.googletagmanager.com",
    "ga4": "https://www.googletagmanager.com",
    "ads": "https://www.googletagmanager.com",
    "meta": "https://connect.facebook.net",
    "clarity": "https://www.clarity.ms",
    "linkedin": "https://snap.licdn.com",
}


def written(text: str, *, carried: bool = False) -> dict[Kind, list[str]]:
    """The tags a page (or, ``carried``, a container) holds: each kind's IDs, in order."""
    plain = _ESCAPED.sub('"', text)
    found: dict[Kind, list[str]] = {}
    for kind in KINDS:
        if carried and kind == "gtm":
            continue  # a container names itself
        rules = (*_WRITTEN[kind], *(_CARRIED.get(kind, ()) if carried else ()))
        ids: list[str] = []
        for rule in rules:
            for match in rule.finditer(plain):
                tag = match.group(1)
                if kind == "ads" and tag.isdigit():
                    tag = f"AW-{tag}"
                if tag not in ids and _shaped(kind, tag) and len(ids) < 10:
                    ids.append(tag)
        if ids:
            found[kind] = ids
    return found


def stopped(policies: list[str], kinds: tuple[Kind, ...]) -> tuple[Kind, ...]:
    """The kinds whose file the site's content rules don't let in. A rule that trusts what a
    trusted script loads ("strict-dynamic") lets them in once the line itself is in."""
    plain = [policy for policy in policies if "'strict-dynamic'" not in policy.lower()]
    return tuple(
        kind
        for kind in kinds
        if not all(
            website_check.allows(
                policy, ("script-src-elem", "script-src", "default-src"), _SCRIPTS[kind]
            )
            for policy in plain
        )
    )


async def _public_file(client: httpx.AsyncClient, url: str) -> tuple[int, str] | None:
    """A platform's own public tag file; None when it didn't answer."""
    try:
        async with asyncio.timeout(MANAGER_SECONDS):
            async with client.stream("GET", url, follow_redirects=False) as answer:
                raw = bytearray()
                async for chunk in answer.aiter_bytes():
                    raw.extend(chunk)
                    if len(raw) >= MANAGER_BYTES:
                        break
                return answer.status_code, bytes(raw[:MANAGER_BYTES]).decode("utf-8", "replace")
    except (TimeoutError, httpx.HTTPError):
        return None


async def look(
    address: str,
    *,
    key: str | None,
    script_url: str,
    tags: Mapping[str, str],
    client: httpx.AsyncClient | None = None,
    resolve: website_check.Resolver = resolve_host,
) -> TagLook:
    """Open the page once, and the container's public file, and say what is written there.
    ``tags``: the site's own entered IDs, by field."""
    host, page = await website_check.open_page(
        address, client=client, resolve=resolve, seconds=website_check.SECONDS
    )
    home = urljoin(address, "/")
    if page is None and address != home:
        # The last page a visitor was on can be gone, or never have been there.
        address = home
        host, page = await website_check.open_page(
            address, client=client, resolve=resolve, seconds=website_check.SECONDS
        )
    at = utcnow()
    mine = {kind: tags[FIELDS[kind]] for kind in KINDS if tags.get(FIELDS[kind])}
    check = (
        await asyncio.to_thread(website_check.read, page, host=host, key=key, script_url=script_url)
        if page is not None
        else website_check.SiteCheck(
            host=host, state="unreachable", platform=None, tag_manager=False
        )
    )
    html = website_check.without_comments(page.html) if page is not None else ""
    on_page = await asyncio.to_thread(written, html)
    found = [
        FoundTag(kind=kind, tag_id=tag, place="page")
        for kind, ids in on_page.items()
        for tag in ids
    ]
    state = check.state
    unknown: list[Kind] = []
    entered = [mine["gtm"]] if "gtm" in mine else []
    containers = list(dict.fromkeys([*on_page.get("gtm", [])[:2], *entered]))
    async with _files(client) as files:
        for container in containers:
            answer = await _public_file(
                files, f"https://www.googletagmanager.com/gtm.js?id={container}"
            )
            if answer is None:
                continue
            if answer[0] == 404 and container == mine.get("gtm"):
                unknown.append("gtm")
            if answer[0] == 200:
                if state == "no_line" and key is not None and key in answer[1]:
                    state = "found"  # the line itself sits in Tag Manager
                inside = await asyncio.to_thread(written, answer[1], carried=True)
                found += [
                    FoundTag(kind=kind, tag_id=tag, place="manager")
                    for kind, ids in inside.items()
                    for tag in ids
                ]
        if "clarity" in mine:
            answer = await _public_file(files, f"https://www.clarity.ms/tag/{mine['clarity']}")
            if answer is not None and answer[0] == 204:
                unknown.append("clarity")
    policies = website_check.policies_of(page, html) if page is not None else []
    return TagLook(
        host=host,
        page=address if page is not None else None,
        state=state,
        tag_manager=check.tag_manager,
        platform=check.platform,
        found=tuple(found),
        blocked=stopped(policies, tuple(mine)),
        unknown=tuple(unknown),
        looked_at=at,
    )


class _files:
    """The client that reads the platforms' public files: the test's own, or a fresh one that
    keeps nothing."""

    def __init__(self, given: httpx.AsyncClient | None) -> None:
        self._given = given
        self._own: httpx.AsyncClient | None = None

    async def __aenter__(self) -> httpx.AsyncClient:
        if self._given is not None:
            return self._given
        self._own = httpx.AsyncClient(
            verify=await outbound.trusted(), timeout=MANAGER_SECONDS, trust_env=False
        )
        return self._own

    async def __aexit__(self, *_: object) -> None:
        if self._own is not None:
            await self._own.aclose()


__all__ = ["FoundTag", "TagLook", "look", "news_of", "note", "stopped", "written"]
