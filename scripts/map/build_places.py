"""Builds ``lead_desk/lead_map/places.tsv``: the towns, neighbourhoods and countries' cities a
typed city can name, each with where it lies.

    python3 scripts/map/build_places.py <folder with the downloads> <places.tsv>

Downloads: GeoNames ``cities1000.txt``, ``admin1CodesASCII.txt`` and ``pin/IN.txt`` (CC BY 4.0),
``india.json``, the outline ``build_shapes.sh`` leaves there, and ``suburbs.txt``,
OpenStreetMap's neighbourhoods of India (ODbL) as the Overpass query in ``README.md`` gives
them. The credit line on the map names both.
"""

from __future__ import annotations

import json
import math
import re
import sys
import unicodedata
from pathlib import Path

HERE = "IN"
#: GeoNames' name of a state or union territory -> its number in the government's directory
#: (LGD), the same number the shapes on the map carry.
STATES = {
    "Andaman and Nicobar": 35, "Andhra Pradesh": 28, "Arunachal Pradesh": 12, "Assam": 18,
    "Bihar": 10, "Chandigarh": 4, "Chhattisgarh": 22,
    "Dadra and Nagar Haveli and Daman and Diu": 38,
    "Delhi": 7, "Goa": 30, "Gujarat": 24, "Haryana": 6, "Himachal Pradesh": 2,
    "Jammu and Kashmir": 1, "Jharkhand": 20, "Karnataka": 29, "Kerala": 32, "Ladakh": 37,
    "Laccadives": 31, "Lakshadweep": 31, "Madhya Pradesh": 23, "Maharashtra": 27, "Manipur": 14,
    "Meghalaya": 17, "Mizoram": 15, "Nagaland": 13, "Odisha": 21, "Puducherry": 34, "Punjab": 3,
    "Rajasthan": 8, "Sikkim": 11, "Tamil Nadu": 33, "Telangana": 36, "Tripura": 16,
    "Uttar Pradesh": 9, "Uttarakhand": 5, "West Bengal": 19,
}  # fmt: skip
WORLD_LEAST = 100_000
NEAR_KM = 40.0
BIG = 400_000


def plain(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text)
    return "".join(c for c in folded if not unicodedata.combining(c)).replace("|", " ").strip()


def key(text: str) -> str:
    return " ".join("".join(c if c.isalpha() else " " for c in plain(text).lower()).split())


def km(a: tuple[float, float], b: tuple[float, float]) -> float:
    dy = math.radians(b[0] - a[0])
    dx = math.radians(b[1] - a[1]) * math.cos(math.radians((a[0] + b[0]) / 2))
    return 6371.0 * math.hypot(dx, dy)


def spellings(name: str, ascii_name: str, others: str) -> list[str]:
    """Latin and Devanagari spellings only, each once, none the name itself."""
    found: list[str] = []
    own = {key(name)}
    for one in [ascii_name, *others.split(",")]:
        latin = one.isascii()
        devanagari = bool(one) and all("\u0900" <= c <= "\u097f" or c == " " for c in one)
        said = key(one) if latin else unicodedata.normalize("NFC", one.strip())
        words = said.split()
        # "PNQ" is an airport and "xi an ning" somebody else's spelling.
        odd = len(said) < 4 or len(words) > 3 or (latin and len(words) > 1 and len(words[0]) < 3)
        if (latin or devanagari) and not odd and said not in own:
            own.add(said)
            found.append(said)
    return found[:9]


def inside(rings: list[list[tuple[float, float]]], lat: float, lon: float) -> bool:
    odd = False
    for ring in rings:
        for (x1, y1), (x2, y2) in zip(ring, ring[1:], strict=False):
            if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
                odd = not odd
    return odd


def main(source: Path, target: Path) -> None:
    shape = json.loads((source / "india.json").read_text())["geometries"][0]["coordinates"]
    rings = [[(x, y) for x, y in ring] for polygon in shape for ring in polygon]
    admin = {}
    for line in (source / "admin1CodesASCII.txt").read_text("utf-8").splitlines():
        code, name, _ascii, _ = line.split("\t")
        if code.startswith(f"{HERE}."):
            admin[code[3:]] = STATES.get(plain(name), 0)
    towns, world, big = [], [], []
    for line in (source / "cities1000.txt").read_text("utf-8").splitlines():
        f = line.split("\t")
        name, lat, lon, country, people = plain(f[1]), float(f[4]), float(f[5]), f[8], int(f[14])
        if f[7] == "PPLX" and people < WORLD_LEAST:
            continue  # part of a town; Navi Mumbai is one too, and a city
        at = f"{lat:.4f}\t{lon:.4f}\t{people}"
        others = ";".join(spellings(f[1], f[2], f[3]))
        if country == HERE:
            towns.append((people, f"T\t{name}\t{admin.get(f[10], 0)}\t{at}\t{others}"))
            if people >= BIG:
                big.append((lat, lon))
        elif (people >= WORLD_LEAST or f[7] == "PPLC") and not inside(rings, lat, lon):
            latin = ";".join(one for one in others.split(";")[:4] if one.isascii())
            world.append((people, f"W\t{name}\t{country}\t{at}\t{latin}"))
    areas = set()
    for line in (source / "suburbs.txt").read_text("utf-8").splitlines():
        lat_, lon_, name, english, _kind, _people = line.split("|")[:6]
        said = plain(english or name)
        at = (float(lat_), float(lon_))
        if len(said) > 2 and said.isascii() and any(km(at, town) <= NEAR_KM for town in big):
            areas.add(f"A\t{said}\t{at[0]:.4f}\t{at[1]:.4f}")
    # Post offices, where GeoNames knows the place itself and not only its district.
    for line in (source / "pin" / "IN.txt").read_text("utf-8").splitlines():
        f = line.split("\t")
        at = (float(f[9]), float(f[10]))
        said = plain(re.sub(r"\(.*?\)|\bS\.?O\b|\bB\.?O\b", "", f[2]))
        if f[11] in ("4", "5", "6") and any(km(at, town) <= NEAR_KM / 2 for town in big):
            areas.add(f"A\t{said}\t{at[0]:.4f}\t{at[1]:.4f}")
    rows = [row for _, row in sorted(towns, key=lambda one: (-one[0], one[1]))]
    rows += [row for _, row in sorted(world, key=lambda one: (-one[0], one[1]))]
    head = "# GeoNames (CC BY 4.0) and OpenStreetMap contributors (ODbL). Built by scripts/map."
    target.write_text("\n".join([head, *rows, *sorted(areas)]) + "\n", "utf-8")
    print(len(towns), "towns", len(world), "cities abroad", len(areas), "areas")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
