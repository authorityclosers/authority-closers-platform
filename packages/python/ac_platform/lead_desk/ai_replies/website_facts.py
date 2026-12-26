"""What a company's own start page says about it, read for the training of its AI answers.

Pure: the page comes from ``website_check.open_page``, which has the rules for opening it.
Only what the page states for machines is read (JSON-LD, the description, links); no AI, no
guess, and never a price. Every text is data from outside: no tags, one line, short. It is
only shown to the owner, whose tap saves it.
"""

from __future__ import annotations

import html as entities
import json
import re
from collections.abc import Iterator, Mapping, Sequence
from datetime import time
from typing import Any, Final
from urllib.parse import urlsplit

from ac_platform.lead_desk.ai_replies import intent

MOST_BYTES: Final = 4000
TEXT_LIMIT: Final = 300
NAME_LIMIT: Final = 60
MOST_OFFERS: Final = 12
MOST_BLOCKS: Final = 20
MOST_NODES: Final = 2000
MOST_LINKS: Final = 3000
_BLOCK_LIMIT: Final = 200_000
_TAG_LIMIT: Final = 4000

_ATTR: Final = re.compile(
    r"""([a-zA-Z:-]{1,40})\s{0,4}=\s{0,4}("[^"]{0,2000}"|'[^']{0,2000}'|[^\s"'<>]{1,2000})"""
)
_HREF: Final = re.compile(r"""href\s{0,4}=\s{0,4}["']([^"'<>\s]{8,500})["']""", re.IGNORECASE)
_TAGS: Final = re.compile(r"<[^<>]{0,2000}>")
_DAYS: Final[dict[str, int]] = {
    name: day for day, name in enumerate(("mo", "tu", "we", "th", "fr", "sa", "su"))
}
_OPEN: Final = re.compile(
    r"^((?:[a-z]{2}(?:\s?-\s?[a-z]{2})?)(?:\s?,\s?[a-z]{2}(?:\s?-\s?[a-z]{2})?)*)\s+"
    r"(\d{1,2}:\d\d)\s?-\s?(\d{1,2}:\d\d)$"
)
# A dentist, a store or a school calls itself by its own kind.
_OF_A_COMPANY: Final = ("sameAs", "telephone", "logo", "contactPoint")
_NO_COMPANY: Final = re.compile(
    r"product|service|offer|person|article|page|item|list|image|video|action|question|answer|"
    r"review|rating|event|course"
)
_BOOKING: Final = ("calendly.com", "cal.com", "calendar.app.google", "zohobookings.in")


def _line(value: Any, limit: int = TEXT_LIMIT) -> str:
    """Words of a stranger's page as plain data."""
    if not isinstance(value, str):
        return ""
    said = _TAGS.sub(" ", entities.unescape(value[: limit * 8]))
    said = " ".join(
        re.sub(r"[<>\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u2069]+", " ", said).split()
    )
    if len(said) <= limit:
        return said
    return f"{said[: limit - 1].rsplit(' ', 1)[0]}…"


def _parts(html: str) -> tuple[str, list[str]]:
    """The page without its scripts and notes, and its JSON-LD blocks: plain searches, so a
    page made to be slow to read costs nothing extra."""
    lower = html.lower()
    if len(lower) != len(html):  # a letter that grows when made small
        html = lower
    kept: list[str] = []
    blocks: list[str] = []
    at, script, note = 0, 0, 0
    while True:
        # Each is looked for again only once it was passed: never the same stretch twice.
        script = lower.find("<script", at) if 0 <= script <= at else script
        note = lower.find("<!--", at) if 0 <= note <= at else note
        starts = [one for one in (script, note) if one >= 0]
        if not starts:
            kept.append(html[at:])
            break
        start = min(starts)
        kept.append(html[at:start])
        if start == note:
            end = lower.find("-->", start + 4)
            if end < 0:
                break
            at = end + 3
            continue
        opened, end = lower.find(">", start), lower.find("</script", start)
        if opened < 0 or end < 0:
            break
        if (
            "ld+json" in lower[start : min(opened, start + _TAG_LIMIT)]
            and len(blocks) < MOST_BLOCKS
            and end - opened <= _BLOCK_LIMIT
        ):
            blocks.append(html[opened + 1 : end])
        shut = lower.find(">", end)
        if shut < 0:
            break
        at = shut + 1
    return "\n".join(kept), blocks


def _nodes(blocks: Sequence[str]) -> list[Mapping[str, Any]]:
    """Every object the page describes, the outer ones first."""
    found: list[Mapping[str, Any]] = []
    waiting: list[Any] = []
    for block in blocks:
        try:
            waiting.append(json.loads(block.strip()))
        except (ValueError, RecursionError):
            continue
    while waiting and len(found) < MOST_NODES:
        one = waiting.pop(0)
        if isinstance(one, Mapping):
            found.append(one)
            waiting += [part for part in one.values() if isinstance(part, Mapping | list)]
        elif isinstance(one, list):
            waiting += [part for part in one[:MOST_NODES] if isinstance(part, Mapping | list)]
    return found


def _types(node: Mapping[str, Any]) -> str:
    kind = node.get("@type")
    names = kind if isinstance(kind, list) else [kind]
    return " ".join(str(one).casefold() for one in names if one)


def _metas(html: str) -> Iterator[dict[str, str]]:
    lower, at = html.lower(), 0
    for _ in range(200):
        start = lower.find("<meta", at)
        end = lower.find(">", start) if start >= 0 else -1
        if end < 0:
            return
        at = end + 1
        if at - start <= _TAG_LIMIT:
            yield {k.lower(): v.strip("\"'") for k, v in _ATTR.findall(html[start:at])}


def _address(raw: Any) -> str:
    if isinstance(raw, list):
        raw = raw[0] if len(raw) == 1 else None  # with several, nobody knows which one
    if isinstance(raw, Mapping):
        keys = ("streetAddress", "addressLocality", "addressRegion", "postalCode")
        parts = [_line(raw.get(key), 160) for key in keys]
        return _line(", ".join(dict.fromkeys(part for part in parts if part)))
    return _line(raw)


def _clock(value: Any) -> str | None:
    match = re.match(r"^T?(\d{1,2}):(\d\d)", str(value or "").strip())
    if match is None:
        return None
    try:
        return time(int(match.group(1)), int(match.group(2))).strftime("%H:%M")
    except ValueError:
        return None


def _day(value: Any) -> int | None:
    name = str(value or "").rstrip("/").rsplit("/", 1)[-1].strip().casefold()
    return _DAYS.get(name[:2]) if name.isalpha() else None


def _listed(words: str) -> set[int] | None:
    days: set[int] = set()
    for part in words.replace(" ", "").split(","):
        ends = [_DAYS.get(one) for one in part.split("-")]
        first, last = ends[0], ends[-1]
        if first is None or last is None:
            return None
        days |= {(first + step) % 7 for step in range((last - first) % 7 + 1)}
    return days


def _hours(node: Mapping[str, Any]) -> dict[str, Any] | None:
    """The opening hours, when every open day has the same ones; else none."""
    spans: dict[int, set[tuple[str, str]]] = {}
    raw = node.get("openingHoursSpecification")
    for one in raw if isinstance(raw, list) else [raw]:
        if not isinstance(one, Mapping):
            continue
        if one.get("validFrom") or one.get("validThrough"):
            continue  # a holiday's own hours
        named = one.get("dayOfWeek")
        opens, closes = _clock(one.get("opens")), _clock(one.get("closes"))
        for name in named if isinstance(named, list) else [named]:
            day = _day(name)
            if day is None or opens is None or closes is None:
                return None
            if opens != closes:  # "00:00 to 00:00" is a closed day
                spans.setdefault(day, set()).add((opens, closes))
    if not spans:
        said = node.get("openingHours")
        for one in said if isinstance(said, list) else [said]:
            if not isinstance(one, str):
                continue
            match = _OPEN.match(one.strip().casefold())
            days = _listed(match.group(1)) if match else None
            if match is None or days is None:
                return None
            opens, closes = _clock(match.group(2)), _clock(match.group(3))
            if opens is None or closes is None:
                return None
            for day in days:
                spans.setdefault(day, set()).add((opens, closes))
    every = {span for found in spans.values() for span in found}
    if len(every) != 1:
        return None
    ((start, end),) = every
    return {"days": sorted(spans), "start": start, "end": end} if start < end else None


def _offers(nodes: Sequence[Mapping[str, Any]]) -> list[str]:
    names: dict[str, str] = {}
    for node in nodes:
        if not re.search(r"\b(?:product|service|course)\b", _types(node)):
            continue
        name = _line(node.get("name"), 200)
        if name and len(name) <= NAME_LIMIT and not intent.money(name):
            names.setdefault(name.casefold(), name)
    return list(names.values())[:MOST_OFFERS]


def _links(urls: Sequence[str]) -> dict[str, str]:
    """The company's own pages elsewhere; where two differ, the first one."""
    found: dict[str, str] = {}
    for raw in urls:
        url = entities.unescape(raw).strip()
        try:
            parts = urlsplit(url)
            host = (parts.hostname or "").removeprefix("www.")
        except ValueError:
            continue
        if parts.scheme not in ("http", "https") or parts.username or re.search(r"[<>\"\s]", url):
            continue
        path = parts.path.strip("/")
        if host == "instagram.com":
            if re.fullmatch(r"[A-Za-z0-9._]{1,30}", path) and path not in ("explore", "accounts"):
                found.setdefault("instagram", f"https://www.instagram.com/{path}")
        elif host in ("youtube.com", "youtu.be", "m.youtube.com"):
            if path and not path.startswith(("embed", "iframe_api", "s/")):
                found.setdefault("youtube", url)
        elif (host == "g.page" and "review" in url) or (
            host in ("search.google.com", "google.com") and "review" in parts.path.casefold()
        ):
            found.setdefault("reviews", url)
        elif path and any(host == one or host.endswith(f".{one}") for one in _BOOKING):
            found.setdefault("booking", url)
    return found


def read(html: str) -> dict[str, Any]:
    """What the page states, at most ``MOST_BYTES`` of it; empty: nothing to use."""
    body, blocks = _parts(html)
    nodes = _nodes(blocks)
    metas = {
        (tag.get("name") or tag.get("property") or "").casefold(): tag.get("content", "")
        for tag in _metas(body)
    }
    # The company itself: whatever has a place or hours, else what calls itself one.
    ours = [node for node in nodes if any(key in node for key in ("address", "openingHours",
            "openingHoursSpecification"))]  # fmt: skip
    ours += [
        node
        for node in nodes
        if re.search(r"organi[sz]ation|business|website", _types(node))
        or (any(key in node for key in _OF_A_COMPANY) and not _NO_COMPANY.search(_types(node)))
    ]
    first = next(iter(ours), {})
    name = next((said for node in ours if (said := _line(node.get("name"), 100))), "")
    told = next((said for node in ours if (said := _line(node.get("description")))), "")
    places = {said for node in ours if (said := _address(node.get("address")))}
    hours = next((one for node in ours if (one := _hours(node)) is not None), None)
    same = [
        url
        for node in (first, *ours)
        for url in (
            node["sameAs"] if isinstance(node.get("sameAs"), list) else [node.get("sameAs")]
        )
        if isinstance(url, str) and len(url) <= 500
    ]
    hrefs = [
        match.group(1) for _, match in zip(range(MOST_LINKS), _HREF.finditer(body), strict=False)
    ]
    found: dict[str, Any] = {
        "name": name or _line(metas.get("og:site_name", ""), 100),
        "description": told
        or _line(metas.get("description", ""))
        or _line(metas.get("og:description", "")),
        "address": places.pop() if len(places) == 1 else "",
        "hours": hours,
        "offers": _offers(nodes),
        "links": _links([*same, *hrefs]),
    }
    found = {key: value for key, value in found.items() if value}
    for part in ("description", "offers", "links"):
        if len(json.dumps(found, ensure_ascii=False).encode()) > MOST_BYTES:
            found.pop(part, None)
    return found


__all__ = ["read"]
