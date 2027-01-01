"use client";

/**
 * India without the live map: for a web view that can't draw it, and first for
 * a connection that is saved or slow. The same shapes and the same numbers,
 * drawn once; a tap opens the same slab.
 */
import { useEffect, useMemo, useState } from "react";

import { STATES } from "./map-facts";
import type { Shown } from "./map-scene";
import { count } from "./map-words";
import type { Areas } from "./topo";
import styles from "./map-page.module.css";

const WIDE = 400;
const [WEST, EAST, SOUTH, NORTH] = [67.6, 98, 6.2, 37.6];
const tall = (lat: number) =>
  Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const UNIT = WIDE / (EAST - WEST);
const HIGH = ((tall(NORTH) - tall(SOUTH)) * 180 * UNIT) / Math.PI;
const place = (lon: number, lat: number) =>
  [
    (lon - WEST) * UNIT,
    ((tall(NORTH) - tall(lat)) * 180 * UNIT) / Math.PI,
  ] as const;
const inside = (lon: number, lat: number) =>
  lon > WEST && lon < EAST && lat > SOUTH && lat < NORTH;

/** One line a state, points nearer than half a pixel left out. */
export function pathsOf(areas: Areas): { state: number; d: string }[] {
  return areas.features.flatMap(({ properties, geometry }) => {
    const polygons =
      geometry.type === "Polygon"
        ? [geometry.coordinates]
        : geometry.type === "MultiPolygon"
          ? geometry.coordinates
          : [];
    let d = "";
    for (const polygon of polygons)
      for (const ring of polygon) {
        let [px, py] = [-9, -9];
        let line = "";
        for (const [lon, lat] of ring) {
          const [x, y] = place(lon, lat);
          if (Math.hypot(x - px, y - py) < 0.5) continue;
          line += `${line ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
          [px, py] = [x, y];
        }
        if (line) d += `${line}Z`;
      }
    return d ? [{ state: Number(properties.s), d }] : [];
  });
}

export function FlatIndia({
  shown,
  chosen,
  onPlace,
  onState,
}: {
  shown: Shown | null;
  chosen: number;
  onPlace: (key: string) => void;
  onState: (state: number) => void;
}) {
  const [areas, setAreas] = useState<Areas | null>(null);
  useEffect(() => {
    let gone = false;
    import("./shapes")
      .then(({ shape }) => shape("states"))
      .then((found) => {
        if (!gone) setAreas(found);
      })
      .catch(() => {}); // the list says it all in words
    return () => {
      gone = true;
    };
  }, []);
  const paths = useMemo(() => (areas ? pathsOf(areas) : []), [areas]);
  // The fullest first, and none on top of another.
  const coins = useMemo(() => {
    const kept: {
      key: string;
      name: string;
      n: number;
      x: number;
      y: number;
    }[] = [];
    for (const one of shown?.points ?? []) {
      if (!inside(one.lon, one.lat)) continue;
      const [x, y] = place(one.lon, one.lat);
      if (kept.every((other) => Math.hypot(other.x - x, other.y - y) > 30))
        kept.push({ key: one.key, name: one.name, n: one.n, x, y });
    }
    return kept;
  }, [shown]);
  return (
    <svg
      className={styles.flat}
      viewBox={`0 0 ${WIDE} ${HIGH.toFixed(0)}`}
      role="img"
      aria-label="India"
    >
      {paths.map(({ state, d }, n) => (
        <path
          key={n}
          d={d}
          data-chosen={state && state === chosen ? "" : undefined}
          style={{ "--v": `${100 * (shown?.heat[state] ?? 0)}%` } as never}
          onClick={state ? () => onState(state) : undefined}
        >
          <title>{STATES[state]?.name ?? ""}</title>
        </path>
      ))}
      {coins.map((one) => (
        <g
          key={one.key}
          transform={`translate(${one.x.toFixed(1)} ${one.y.toFixed(1)})`}
          onClick={() => onPlace(one.key)}
        >
          <circle r="14" />
          <text y="4">{one.n > 999 ? "999+" : count(one.n)}</text>
        </g>
      ))}
    </svg>
  );
}
