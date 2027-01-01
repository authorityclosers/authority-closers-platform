"""The parts of India's outer line with a neighbour on the other side, as lines.

    python3 land_border.py <outline.geojson> <other countries.geojson> <out.geojson>

A point of the Survey of India's line is on land when another country lies within ``NEAR_KM``
of it; the line itself is taken over unchanged, only cut. Coasts are what is left out.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

NEAR_KM = 14.0
SHORTEST = 12
CELL = 0.2


def rings(shape: dict) -> list[list[list[float]]]:
    found = []
    for one in shape.get("features") or shape.get("geometries") or [shape]:
        geometry = one.get("geometry", one)
        if not geometry:
            continue
        parts = geometry["coordinates"]
        for polygon in [parts] if geometry["type"] == "Polygon" else parts:
            found += polygon
    return found


def main(outline: str, others: str, out: str) -> None:
    near: dict[tuple[int, int], list[tuple[float, float]]] = {}
    for ring in rings(json.loads(Path(others).read_text())):
        for (x1, y1), (x2, y2) in zip(ring, ring[1:], strict=False):
            if not (60 < x1 < 105 and 0 < y1 < 42):
                continue
            steps = max(1, int(math.hypot(x2 - x1, y2 - y1) / 0.03))
            for n in range(steps):
                x, y = x1 + (x2 - x1) * n / steps, y1 + (y2 - y1) * n / steps
                near.setdefault((int(x / CELL), int(y / CELL)), []).append((x, y))

    def on_land(x: float, y: float) -> bool:
        wide = math.cos(math.radians(y))
        for cx in range(int(x / CELL) - 1, int(x / CELL) + 2):
            for cy in range(int(y / CELL) - 1, int(y / CELL) + 2):
                for ox, oy in near.get((cx, cy), ()):
                    if math.hypot((ox - x) * wide, oy - y) * 111.2 < NEAR_KM:
                        return True
        return False

    lines = []
    for ring in rings(json.loads(Path(outline).read_text())):
        if len(ring) < 200:
            continue  # an island
        marks = [on_land(x, y) for x, y in ring]
        # A short stretch between two of the other kind belongs to them.
        at = 0
        while at < len(marks):
            end = at
            while end < len(marks) and marks[end] == marks[at]:
                end += 1
            if end - at < SHORTEST and at > 0 and end < len(marks):
                marks[at:end] = [not marks[at]] * (end - at)
            at = end
        line: list[list[float]] = []
        for mark, point in zip([*marks, False], [*ring, ring[-1]], strict=True):
            if mark:
                line.append(point)
            elif len(line) > 1:
                lines.append(line)
                line = []
            else:
                line = []
    shape = {"type": "MultiLineString", "coordinates": lines}
    one = {"type": "Feature", "properties": {}, "geometry": shape}
    Path(out).write_text(json.dumps({"type": "FeatureCollection", "features": [one]}))
    total = sum(
        math.hypot((b[0] - a[0]) * math.cos(math.radians(a[1])), b[1] - a[1]) * 111.2
        for line in lines
        for a, b in zip(line, line[1:], strict=False)
    )
    print(f"{len(lines)} stretches of land border, {total:,.0f} km")


if __name__ == "__main__":
    main(*sys.argv[1:4])
