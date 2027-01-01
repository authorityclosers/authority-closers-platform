import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { STATES } from "./map-facts";
import {
  baseStyle,
  lineLayers,
  HOME_FADES,
  nameLayers,
  STREETS,
  streetLayers,
  TILE_LAYERS,
  TILE_PLACES,
} from "./map-style";
import type { Look } from "./map-look";
import { areasOf, type Area, type Areas, type Pair } from "./topo";

/**
 * India's outer border is drawn as the Survey of India shows it, always from our
 * own shape and never from the street tiles, whose border is another one. These
 * checks hold that: what is inside, how large it is, and that nothing on the map
 * reads a border or a country's name from a tile.
 */
const file = (name: string): Areas =>
  areasOf(
    JSON.parse(readFileSync(join(__dirname, "data", `${name}.json`), "utf8")),
  );
const ringsOf = (area: Area): Pair[][] =>
  area.geometry.type === "MultiPolygon"
    ? area.geometry.coordinates.flat()
    : area.geometry.type === "Polygon"
      ? area.geometry.coordinates
      : [];
function inside(areas: readonly Area[], lon: number, lat: number): boolean {
  let hit = false;
  for (const ring of areas.flatMap(ringsOf))
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[j];
      if (
        ay > lat !== by > lat &&
        lon < ((bx - ax) * (lat - ay)) / (by - ay) + ax
      )
        hit = !hit;
    }
  return hit;
}
/** Square kilometres on a globe of 6,371 km. */
function size(areas: readonly Area[]): number {
  const to = Math.PI / 180;
  let sum = 0;
  for (const ring of areas.flatMap(ringsOf))
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
      sum +=
        (ring[i][0] - ring[j][0]) *
        to *
        (2 + Math.sin(ring[i][1] * to) + Math.sin(ring[j][1] * to));
  return Math.abs((sum * 6371 * 6371) / 2);
}

const outline = file("outline").features;
const states = file("states").features;
const state = (id: number) =>
  states.filter((area) => Number(area.properties.s) === id);

describe("India as the Survey of India shows it", () => {
  it.each([
    ["Gilgit", 74.31, 35.92],
    ["Skardu", 75.63, 35.3],
    ["Muzaffarabad", 73.47, 34.37],
    ["Mirpur", 73.75, 33.15],
    ["the Siachen glacier", 77.1, 35.42],
    ["the Shaksgam valley", 76.6, 36.0],
    ["Aksai Chin", 79.4, 35.1],
    ["Demchok", 79.45, 32.7],
    ["Leh", 77.58, 34.16],
    ["Tawang", 91.86, 27.59],
    ["Walong", 97.0, 28.13],
    ["Itanagar", 93.61, 27.09],
    ["Port Blair", 92.73, 11.65],
    ["Sir Creek's Indian side", 68.75, 23.85],
  ])("%s is inside", (_, lon, lat) => {
    expect(inside(outline, lon, lat)).toBe(true);
    expect(inside(states, lon, lat)).toBe(true);
  });

  it.each([
    ["Lahore", 74.34, 31.55],
    ["Islamabad", 73.05, 33.69],
    ["Kathmandu", 85.32, 27.71],
    ["Thimphu", 89.64, 27.47],
    ["Dhaka", 90.41, 23.81],
    ["Lhasa", 91.12, 29.65],
    ["Colombo", 79.86, 6.93],
  ])("%s is outside", (_, lon, lat) => {
    expect(inside(outline, lon, lat)).toBe(false);
  });

  it("is as large as the country says it is", () => {
    // 3,287,263 square kilometres in the government's own books.
    expect(size(outline) / 3_287_263).toBeGreaterThan(0.985);
    expect(size(outline) / 3_287_263).toBeLessThan(1.015);
    // Jammu and Kashmir with Ladakh 222,236, Arunachal Pradesh 83,743.
    expect(size([...state(1), ...state(37)]) / 222_236).toBeGreaterThan(0.98);
    expect(size([...state(1), ...state(37)]) / 222_236).toBeLessThan(1.02);
    expect(size(state(12)) / 83_743).toBeGreaterThan(0.97);
  });

  it("knows every state it draws, and draws every state it knows", () => {
    // 0: the few strips the Survey itself leaves open between two states. They
    // are inside India and belong to no state's number.
    const drawn = new Set(
      states.map((area) => Number(area.properties.s)).filter(Boolean),
    );
    expect([...drawn].sort((a, b) => a - b)).toEqual(
      Object.keys(STATES)
        .map(Number)
        .sort((a, b) => a - b),
    );
  });

  it("has its land border in one unbroken line", () => {
    const line = file("border").features;
    expect(line.length).toBe(1);
    expect(["LineString", "MultiLineString"]).toContain(line[0].geometry.type);
  });
});

describe("nothing of the street tiles draws a border", () => {
  const look = new Proxy({} as Look, { get: () => "white" });
  const layers = [
    ...baseStyle(look, "white", "/map-tiles").layers,
    ...streetLayers(look),
    ...lineLayers(look),
    ...nameLayers(look),
  ];
  const fromTiles = layers.filter(
    (layer) => "source" in layer && layer.source === STREETS,
  );

  it("ends the neighbours' coarse lines before India's ground fades", () => {
    const line = layers.find((layer) => layer.id === "world-line");
    expect(line && "maxzoom" in line && line.maxzoom).toBeLessThanOrEqual(
      HOME_FADES,
    );
  });

  it("reads only water, green, roads, houses and towns from them", () => {
    expect(fromTiles.length).toBeGreaterThan(5);
    for (const layer of fromTiles) {
      const from = "source-layer" in layer ? layer["source-layer"] : null;
      expect(TILE_LAYERS).toContain(from);
      expect(from).not.toBe("boundary");
    }
  });

  it("names no country and no state from them", () => {
    for (const kind of ["country", "state", "continent", "province"])
      expect(TILE_PLACES).not.toContain(kind);
    for (const layer of fromTiles)
      if ("source-layer" in layer && layer["source-layer"] === "place") {
        const kinds = JSON.stringify("filter" in layer ? layer.filter : "");
        expect(kinds).not.toMatch(/"(country|state|continent|province)"/);
        expect(kinds).toContain("class");
      }
  });
});
