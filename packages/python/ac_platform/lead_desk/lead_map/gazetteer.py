"""A city as people type it ("Poona", "wai, dist satara", "दुबई") read as one place on earth.

The lead desk's own reader (``lead_desk/places.py``) goes first, so the map and "top cities"
say the same. Then the towns of India, then the large cities abroad. A name that several towns
carry is the one whose state stands beside it, else the one far larger than the rest; when
none is, it is no place at all: a lead is never put where it may not be.
"""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from typing import Final

from ac_platform.lead_desk import places as desk_places

SOURCE: Final = Path(__file__).with_name("places.tsv")
INDIA: Final = "IN"
#: One of several towns of a name is meant without saying so when it is this much larger.
LARGER: Final = 4
#: A neighbourhood belongs to a city this near, and one name twice in it is one place only
#: when both lie this close.
AREA_KM: Final = 40.0
SAME_KM: Final = 4.0
#: "Wai, Satara": a town and its district's far larger one, near each other.
DISTRICT_KM: Final = 140.0
TOWN: Final = 500_000
#: A town named inside a longer sentence is at least this large.
INSIDE: Final = 50_000
#: "Dubai" is also a village in Uttar Pradesh: a city abroad is meant when it is this large and
#: this many times larger.
ABROAD: Final = 1_000_000
ABROAD_LARGER: Final = 50

STATES: Final[dict[int, tuple[str, ...]]] = {
    1: ("Jammu and Kashmir", "jammu kashmir", "j k"),
    2: ("Himachal Pradesh", "himachal", "hp"),
    3: ("Punjab",),
    4: ("Chandigarh",),
    5: ("Uttarakhand", "uttaranchal"),
    6: ("Haryana",),
    7: ("Delhi",),
    8: ("Rajasthan",),
    9: ("Uttar Pradesh", "up", "u p"),
    10: ("Bihar",),
    11: ("Sikkim",),
    12: ("Arunachal Pradesh", "arunachal"),
    13: ("Nagaland",),
    14: ("Manipur",),
    15: ("Mizoram",),
    16: ("Tripura",),
    17: ("Meghalaya",),
    18: ("Assam",),
    19: ("West Bengal", "wb", "w b", "bengal"),
    20: ("Jharkhand",),
    21: ("Odisha", "orissa"),
    22: ("Chhattisgarh", "chattisgarh"),
    23: ("Madhya Pradesh", "mp", "m p"),
    24: ("Gujarat", "gujrat"),
    27: ("Maharashtra", "mh", "maharastra"),
    28: ("Andhra Pradesh", "andhra", "ap"),
    29: ("Karnataka",),
    30: ("Goa",),
    31: ("Lakshadweep",),
    32: ("Kerala",),
    33: ("Tamil Nadu", "tamilnadu", "tn"),
    34: ("Puducherry", "pondicherry"),
    35: ("Andaman and Nicobar Islands", "andaman"),
    36: ("Telangana",),
    37: ("Ladakh",),
    38: ("Dadra and Nagar Haveli and Daman and Diu", "daman", "silvassa"),
}
#: The desk's own names where the public list still has the older one.
_RENAMED: Final[dict[str, str]] = {
    "Ahilyanagar": "Ahmednagar",
    "Chhatrapati Sambhajinagar": "Aurangabad",
    "Dharashiv": "Osmanabad",
}
_COUNTRY: Final = frozenset({"india", "bharat", "in", "uae", "usa", "uk"})


@dataclass(frozen=True, slots=True)
class Spot:
    """One place: ``state`` is its number in the government's directory (0 abroad)."""

    key: str
    name: str
    country: str
    state: int
    lat: float
    lon: float
    people: int


def said(text: str) -> str:
    """Letters only, one space between words, no accents: how two spellings are compared."""
    folded = unicodedata.normalize("NFKD", text.casefold())
    kept = "".join(c for c in folded if "\u0900" <= c <= "\u097f" or not unicodedata.combining(c))
    kept = unicodedata.normalize("NFC", kept)
    marks = "".join(
        c if c.isalpha() or "\u0900" <= c <= "\u0963" or c in "\u200c\u200d" else " " for c in kept
    )
    return " ".join(marks.split())


def km(one: tuple[float, float], two: tuple[float, float]) -> float:
    a, b = math.radians(one[0]), math.radians(two[0])
    half = (
        math.sin((b - a) / 2) ** 2
        + math.cos(a) * math.cos(b) * math.sin(math.radians(two[1] - one[1]) / 2) ** 2
    )
    return 2 * 6371.0 * math.asin(min(1.0, math.sqrt(half)))


@dataclass(frozen=True, slots=True)
class _Known:
    india: dict[str, list[Spot]]
    abroad: dict[str, list[Spot]]
    areas: dict[str, list[tuple[float, float]]]
    keys: dict[str, Spot]


@lru_cache(maxsize=1)
def _known() -> _Known:
    known = _Known({}, {}, {}, {})
    for line in SOURCE.read_text("utf-8").splitlines():
        parts = line.split("\t")
        if parts[0] == "A":
            known.areas.setdefault(said(parts[1]), []).append((float(parts[2]), float(parts[3])))
            continue
        if parts[0] not in ("T", "W"):
            continue
        kind, name, where, lat, lon, people, others = parts
        home = kind == "T"
        state = int(where) if home else 0
        country = INDIA if home else where
        slug = re.sub(r"[^a-z0-9]+", "-", said(name)).strip("-")
        key = f"{country.lower()}-{state}-{slug}" if home else f"{country.lower()}-{slug}"
        if key in known.keys:
            continue  # a smaller one of the same name in the same state
        spot = Spot(key, name, country, state, float(lat), float(lon), int(people))
        known.keys[key] = spot
        table = known.india if home else known.abroad
        for spelling in dict.fromkeys([said(name), *others.split(";")]):
            if spelling:
                table.setdefault(spelling, []).append(spot)
    # One name for a town in the whole app: the desk's ("Solapur", not "Sholapur").
    for desk in desk_places.CITIES:
        meant = _of_desk(desk, known.india, set())
        if meant is not None:
            known.keys[meant.key] = replace(meant, name=desk)
    return known


def _states_in(text: str) -> set[int]:
    padded = f" {text} "
    return {
        number
        for number, names in STATES.items()
        # "Noida, Delhi": these two are named as the city near by.
        if number not in (4, 7) and any(f" {said(name)} " in padded for name in names)
    }


def _one(name: str, found: list[Spot], states: set[int]) -> Spot | None:
    """The one town meant, or None when it could be another. A town's own name goes before
    another town's other spelling."""
    found = [spot for spot in found if said(spot.name) == name] or found
    if states:
        found = [spot for spot in found if spot.state in states]
    if not found:
        return None
    first, *rest = sorted(found, key=lambda spot: -spot.people)
    if any(spot.people * LARGER > first.people for spot in rest):
        return None
    return first


def _named(text: str, states: set[int]) -> list[Spot]:
    """The towns a stretch of words names: whole, else its longest runs of words."""
    known = _known()
    words = [word for word in text.split() if word not in desk_places.NOISE]
    size = len(words)
    for length in range(min(size, 4), 0, -1):
        runs = [" ".join(words[at : at + length]) for at in range(size - length + 1)]
        # A word inside a sentence is as often a surname or "sector" as a small town.
        hits = [
            spot
            for run in runs
            if (spot := _one(run, known.india.get(run, []), states)) is not None
            and (length == size or (len(run) > 4 and spot.people >= INSIDE))
        ]
        if hits:
            return hits
    return []


@lru_cache(maxsize=20_000)
def find(raw: str) -> Spot | None:
    """The place a typed city names, or None: nothing known, or two different ones."""
    if not raw or len(raw) > 200:
        return None
    known = _known()
    whole = said(raw)
    states = _states_in(whole)
    if whole in STATE_NAMES:
        return None  # a state alone is no city
    found: list[Spot] = []
    for part in re.split(r"[,/;|()\n-]+", raw):
        text = said(part)
        if text and text not in STATE_NAMES and text not in _COUNTRY:
            found += [spot for spot in _named(text, states) if spot not in found]
    found = [known.keys[spot.key] for spot in found]
    if len(found) == 2:
        small, large = sorted(found, key=lambda spot: spot.people)
        near = km((small.lat, small.lon), (large.lat, large.lon)) <= DISTRICT_KM
        town = small.people <= TOWN and small.people * 2 <= large.people
        if near and town:
            return small
        if not near or small.people > TOWN:
            return None
    desk = desk_places.place(raw)
    if desk is not None:
        spot = _of_desk(desk, known.india, states)
        if spot is not None:
            return known.keys[spot.key]
    abroad = _abroad(raw, whole)
    if abroad and not states:
        larger = all(spot.people * ABROAD_LARGER < abroad.people for spot in found)
        if larger and (not found or abroad.people >= ABROAD):
            return abroad
    return found[0] if len(found) == 1 else None


def _abroad(raw: str, whole: str) -> Spot | None:
    for name in [whole, *(said(part) for part in raw.split(","))]:
        spot = _one(name, _known().abroad.get(name, []), set())
        if spot is not None:
            return spot
    return None


def _of_desk(desk: str, india: dict[str, list[Spot]], states: set[int]) -> Spot | None:
    """The town the desk's own list means. That list is Maharashtra's first."""
    for name in (said(desk), said(_RENAMED.get(desk, desk))):
        spots = india.get(name, [])
        mine = [spot for spot in spots if spot.state == 27] if not states else []
        spot = _one(name, mine, states) or _one(name, spots, states)
        if spot is not None:
            return spot
    return None


STATE_NAMES: Final = frozenset(said(name) for names in STATES.values() for name in names) - {
    # These are cities too.
    "delhi",
    "chandigarh",
    "puducherry",
    "pondicherry",
    "daman",
    "silvassa",
}


def by_key(key: str) -> Spot | None:
    return _known().keys.get(key)


def area(name: str, city: str) -> tuple[Spot, tuple[float, float] | None] | None:
    """A city and, when it is known without a doubt, where in it a neighbourhood lies."""
    town = find(city)
    if town is None:
        return None
    there = [
        at for at in _known().areas.get(said(name), []) if km(at, (town.lat, town.lon)) <= AREA_KM
    ]
    if not there or any(km(there[0], at) > SAME_KM for at in there[1:]):
        return town, None
    return town, there[0]
