"""What a company's website says about the company, as short facts its owner can keep.

``ai_replies/website_facts`` reads what a page states in the open formats; a small company's
page often has only a title, a phone link and an address in the footer, so this reads those
too. Fixed rules, no model: a fact is the page's own words or it is not there.
"""

from __future__ import annotations

import html as entities
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, Literal
from urllib.parse import unquote, urljoin, urlsplit

from ac_platform.lead_desk.ai_replies import website_facts
from ac_platform.lead_desk.websites import normalise_host

FactId = Literal["name", "about", "offers", "address", "phone", "email", "hours", "links"]
FACTS: Final[tuple[FactId, ...]] = (
    "name",
    "about",
    "offers",
    "address",
    "phone",
    "email",
    "hours",
    "links",
)
LONGEST: Final[Mapping[str, int]] = {
    "name": 80,
    "about": 500,
    "offers": 500,
    "address": 300,
    "phone": 40,
    "email": 120,
    "hours": 80,
    "links": 300,
}
_DAYS: Final = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
_TITLE: Final = re.compile(r"<title[^>]{0,200}>([^<]{1,400})</title", re.IGNORECASE)
_SPLIT: Final = re.compile(r"\s+[|–—\-:·•]\s+|\s*[|]\s*")
_LINK: Final = re.compile(r"""href\s{0,4}=\s{0,4}["']([^"'<>]{1,400})["']""", re.IGNORECASE)
_CONTACT: Final = re.compile(r"contact|about|reach-us|find-us|visit-us", re.IGNORECASE)
_NO_NAME: Final = frozenset({"home", "home page", "homepage", "welcome", "index", "untitled"})
_PIN: Final = re.compile(r"([A-Z][A-Za-z .]{2,40}?)[\s,\-–]{1,4}[1-9][0-9]{2}\s?[0-9]{3}\b")
_MOST_LINKS: Final = 600
_EMAIL: Final = re.compile(r"[^@\s<>\"',;]{1,64}@[a-z0-9.-]{1,80}\.[a-z]{2,24}", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class Reading:
    facts: dict[FactId, str]
    # The same as ``ai_replies/website_facts`` keeps it, for the AI's own page.
    found: dict[str, Any]
    # The site's own contact or about page, when this page has one.
    more: str | None


def _said(value: Any, limit: int) -> str:
    return website_facts._line(value, limit)


def _title_name(html: str, host: str) -> str:
    """The part of the page's title that is the company: the one the address repeats."""
    match = _TITLE.search(html)
    parts = [_said(part, 80) for part in _SPLIT.split(entities.unescape(match[1]))] if match else []
    parts = [part for part in parts if len(part) >= 2 and part.casefold() not in _NO_NAME]
    label = re.sub(r"[^a-z0-9]", "", host.split(".")[0].casefold())
    for part in parts:
        words = re.sub(r"[^a-z0-9]", "", part.casefold())
        if words and (words in label or label in words):
            return part
    return parts[0] if len(parts) == 1 and len(parts[0]) <= 40 else ""


def host_name(host: str) -> str:
    """A name to begin with from the address alone: ``neelmoti-homes.in`` is Neelmoti Homes."""
    label = host.split(".")[0]
    return " ".join(word.capitalize() for word in re.split(r"[-_]+", label) if word)[:80]


def _phone(raw: str) -> str:
    digits = re.sub(r"[^0-9+]", "", unquote(raw))
    plain = digits.lstrip("+")
    if len(plain) == 12 and plain.startswith("91"):
        return f"+91 {plain[2:7]} {plain[7:]}"
    if len(plain) == 11 and plain.startswith("0"):
        plain = plain[1:]
    if len(plain) == 10 and plain[0] in "6789":
        return f"+91 {plain[:5]} {plain[5:]}"
    return (digits if digits.startswith("+") else plain) if 8 <= len(plain) <= 15 else ""


def hours_line(hours: Mapping[str, Any] | None) -> str:
    """ "Mon to Sat, 10:00 to 19:00"."""
    if not hours:
        return ""
    days = [day for day in hours.get("days", ()) if isinstance(day, int) and 0 <= day <= 6]
    if not days:
        return ""
    if len(days) > 2 and days == list(range(days[0], days[-1] + 1)):
        said = "Every day" if len(days) == 7 else f"{_DAYS[days[0]]} to {_DAYS[days[-1]]}"
    else:
        said = ", ".join(_DAYS[day] for day in days)
    return f"{said}, {hours.get('start')} to {hours.get('end')}"


def _short(url: str) -> str:
    parts = urlsplit(url)
    return f"{(parts.hostname or '').removeprefix('www.')}{parts.path.rstrip('/')}"


def city_of(address: str) -> str:
    """The word before an Indian PIN code: "…, Pune 411045"."""
    match = _PIN.search(address)
    if match is None:
        return ""
    return match[1].split(",")[-1].strip(" .-")[:100]


def read(html: str, host: str) -> Reading:
    found = website_facts.read(html)
    hrefs = [
        entities.unescape(match[1]).strip()
        for _, match in zip(range(_MOST_LINKS), _LINK.finditer(html), strict=False)
    ]
    phones = [
        said
        for href in hrefs
        if (
            said := _phone(href[4:])
            if href.casefold().startswith("tel:")
            else _phone(urlsplit(href).path)
            if re.match(r"https?://(?:www\.)?wa\.me/", href, re.IGNORECASE)
            else ""
        )
    ]
    emails = [
        match[0]
        for href in hrefs
        if href.casefold().startswith("mailto:")
        and (match := _EMAIL.fullmatch(unquote(href[7:].split("?")[0]).strip()))
    ]
    links: Mapping[str, str] = found.get("links", {})
    facts: dict[FactId, str] = {
        "name": _said(found.get("name"), 80) or _title_name(html, host),
        "about": _said(found.get("description"), LONGEST["about"]),
        "offers": _said(", ".join(found.get("offers", ())), LONGEST["offers"]),
        "address": _said(found.get("address"), LONGEST["address"]),
        "phone": phones[0] if phones else "",
        "email": emails[0][: LONGEST["email"]] if emails else "",
        "hours": hours_line(found.get("hours")),
        "links": ", ".join(_short(url) for url in links.values())[: LONGEST["links"]],
    }
    return Reading({key: said for key, said in facts.items() if said}, found, _more(hrefs, host))


def _more(hrefs: Sequence[str], host: str) -> str | None:
    base = f"https://{host}/"
    for want in ("contact", ""):
        for href in hrefs:
            try:
                url = urlsplit(urljoin(base, href))
            except ValueError:
                continue
            if (
                url.scheme in ("http", "https")
                and normalise_host(url.hostname) == host
                and _CONTACT.search(url.path)
                and want in url.path.casefold()
                and url.path.strip("/")
            ):
                return f"https://{url.hostname}{url.path}"[:400]
    return None


def says_name(reading: Reading, name: str) -> bool:
    """Whether a page we guessed is this company's: it says every word of the name."""
    words = [word for word in re.findall(r"\w+", name.casefold()) if len(word) > 2]
    said = " ".join((reading.facts.get("name", ""), reading.facts.get("about", ""))).casefold()
    return bool(words) and all(word in said for word in words)


def guesses(name: str) -> list[str]:
    """Where a company of this name would have its page."""
    label = re.sub(r"[^a-z0-9]", "", name.casefold())
    return [f"{label}.{end}" for end in ("com", "in", "co.in")] if 4 <= len(label) <= 40 else []


__all__ = [
    "FACTS",
    "LONGEST",
    "FactId",
    "Reading",
    "city_of",
    "guesses",
    "host_name",
    "hours_line",
    "read",
    "says_name",
]
