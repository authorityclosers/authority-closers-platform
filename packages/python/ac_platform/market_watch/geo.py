"""Where an area lies, so the board can say how far. Off until a server is named.

OpenStreetMap's data through any Nominatim server (``AC_MARKET_GEOCODER_URL``). Its rules:
one question a second, answers kept on the board for its month, "OpenStreetMap contributors" on the
screen. Without a server, or without an answer, there is no distance: the board says the area
and stands the companies in the order of their prices. A distance is never guessed.
"""

from __future__ import annotations

import math
import os
import time
from typing import Any, Final, Protocol

import httpx

SETTING: Final = "AC_MARKET_GEOCODER_URL"
CREDIT: Final = "OpenStreetMap contributors"
FAR: Final = 60.0  # another city is not "near"


class Places(Protocol):
    def find(self, area: str, city: str) -> tuple[float, float] | None: ...


class Nominatim:
    def __init__(self, url: str) -> None:
        self._url = url.rstrip("/")
        self._last = 0.0
        self._known: dict[tuple[str, str], tuple[float, float] | None] = {}

    def find(self, area: str, city: str) -> tuple[float, float] | None:
        key = (area.casefold(), city.casefold())
        if key not in self._known:
            self._known[key] = self._ask(area, city)
        return self._known[key]

    def _ask(self, area: str, city: str) -> tuple[float, float] | None:
        time.sleep(max(0.0, 1.1 - (time.monotonic() - self._last)))
        self._last = time.monotonic()
        try:
            response = httpx.get(
                f"{self._url}/search",
                params={"q": f"{area}, {city}, India", "format": "jsonv2", "limit": "1"},
                headers={"User-Agent": "SalesXRay-Market/1"},
                timeout=10.0,
            )
            first: Any = response.json()[0] if response.status_code == 200 else None
            at = (float(first["lat"]), float(first["lon"])) if first else None
        except (httpx.HTTPError, ValueError, TypeError, KeyError, IndexError):
            return None
        return at if at and -90 <= at[0] <= 90 and -180 <= at[1] <= 180 else None


def places() -> Places | None:
    url = os.environ.get(SETTING, "").strip()
    return Nominatim(url) if url.startswith("https://") else None


def between(one: tuple[float, float], two: tuple[float, float]) -> tuple[float, int]:
    """Kilometres in a straight line, and the direction from one to two in degrees."""
    a, b = math.radians(one[0]), math.radians(two[0])
    across = math.radians(two[1] - one[1])
    half = math.sin((b - a) / 2) ** 2 + math.cos(a) * math.cos(b) * math.sin(across / 2) ** 2
    km = 2 * 6371.0 * math.asin(min(1.0, math.sqrt(half)))
    turn = math.degrees(
        math.atan2(
            math.sin(across) * math.cos(b),
            math.cos(a) * math.sin(b) - math.sin(a) * math.cos(b) * math.cos(across),
        )
    )
    return round(km, 1), round(turn) % 360
