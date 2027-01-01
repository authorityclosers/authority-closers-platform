/**
 * What the map is drawn of, back to front. Our own shapes from the globe to a
 * city, and the streets, water and buildings of the tiles from there on.
 *
 * The border: India's outer line is the Survey of India's (scripts/map). The
 * tiles carry other people's borders and the names of countries and states; no
 * layer here reads them (map-border.test.ts), so no other border can show.
 */
import type {
  ExpressionSpecification,
  LayerSpecification,
  StyleSpecification,
} from "maplibre-gl";

import type { Look } from "./map-look";
import { NEAR } from "./map-words";

export const STREETS = "streets";
/** From here the tiles' own water says where the land ends. */
export const STREETS_FROM = 8.4;
export const HOME_FADES = STREETS_FROM - 0.8;
export const FONT = ["system-ui"];
/** The layers of the tiles that may be drawn. Not `boundary`. */
export const TILE_LAYERS = [
  "water",
  "landcover",
  "park",
  "transportation",
  "transportation_name",
  "building",
  "place",
] as const;
/** Of the tiles' named places only these. Not `country`, not `state`. */
export const TILE_PLACES = [
  "city",
  "town",
  "village",
  "suburb",
  "quarter",
  "neighbourhood",
] as const;

type By = [number, number][];
const zoom = (stops: By, base = 1): ExpressionSpecification =>
  [
    "interpolate",
    ["exponential", base],
    ["zoom"],
    ...stops.flat(),
  ] as unknown as ExpressionSpecification;
const NAME: ExpressionSpecification = [
  "coalesce",
  ["get", "name:en"],
  ["get", "name:latin"],
  ["get", "name"],
];
const heat = (look: Look, tone: string): ExpressionSpecification => [
  "interpolate",
  ["linear"],
  ["coalesce", ["feature-state", "v"], 0],
  0,
  look.home,
  1,
  tone,
];
/** How high the fullest state stands when the map is tilted, in metres. */
export const RISE_M = 260_000;
export const RISE: ExpressionSpecification = [
  "*",
  ["coalesce", ["feature-state", "v"], 0],
  RISE_M,
];
export const heatOf = heat;

export function landLayers(look: Look, tone: string): LayerSpecification[] {
  const gone = zoom([
    [HOME_FADES, 1],
    [STREETS_FROM + 0.4, 0],
  ]);
  return [
    {
      id: "ground",
      type: "background",
      paint: { "background-color": look.sea },
    },
    {
      id: "world",
      type: "fill",
      source: "world",
      paint: { "fill-color": look.land, "fill-opacity": gone },
    },
    {
      id: "world-line",
      type: "line",
      source: "world",
      filter: ["!=", ["get", "c"], "IND"],
      // These are coarse and run a few km into India: they end before India's
      // own ground, which lies on them, starts to fade.
      maxzoom: HOME_FADES,
      paint: { "line-color": look.line, "line-width": 0.6 },
    },
    {
      id: "home",
      type: "fill",
      source: "outline",
      paint: { "fill-color": look.home, "fill-opacity": gone },
    },
    {
      id: "states",
      type: "fill",
      source: "states",
      maxzoom: STREETS_FROM + 0.4,
      paint: {
        "fill-color": heat(look, tone),
        "fill-antialias": false,
        "fill-opacity": zoom([
          [6.2, 1],
          [STREETS_FROM, 0],
        ]),
      },
    },
  ];
}

export function streetLayers(look: Look): LayerSpecification[] {
  const from = { source: STREETS } as const;
  const road = (
    id: string,
    classes: string[],
    minzoom: number,
    wide: By,
    colour: string,
  ): LayerSpecification => ({
    ...from,
    id,
    type: "line",
    "source-layer": "transportation",
    minzoom,
    filter: ["match", ["get", "class"], classes, true, false],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": colour, "line-width": zoom(wide, 1.5) },
  });
  return [
    {
      ...from,
      id: "green",
      type: "fill",
      "source-layer": "landcover",
      minzoom: STREETS_FROM,
      filter: ["match", ["get", "class"], ["wood", "grass"], true, false],
      paint: { "fill-color": look.green, "fill-opacity": 0.6 },
    },
    {
      ...from,
      id: "park",
      type: "fill",
      "source-layer": "park",
      minzoom: STREETS_FROM,
      paint: { "fill-color": look.green, "fill-opacity": 0.75 },
    },
    {
      ...from,
      id: "water",
      type: "fill",
      "source-layer": "water",
      minzoom: STREETS_FROM - 1.4,
      paint: {
        "fill-color": look.water,
        "fill-opacity": zoom([
          [STREETS_FROM - 1.4, 0],
          [STREETS_FROM - 0.6, 1],
        ]),
      },
    },
    road(
      "lane",
      ["minor", "service", "track"],
      12.5,
      [
        [12.5, 0.4],
        [15, 3],
        [18, 14],
      ],
      look.road,
    ),
    road(
      "street-case",
      ["secondary", "tertiary"],
      11,
      [
        [11, 1.4],
        [15, 8],
        [18, 24],
      ],
      look["road-case"],
    ),
    road(
      "street",
      ["secondary", "tertiary"],
      9.5,
      [
        [9.5, 0.4],
        [12, 1.6],
        [15, 6],
        [18, 21],
      ],
      look.road,
    ),
    road(
      "highway-case",
      ["motorway", "trunk", "primary"],
      8,
      [
        [8, 1.4],
        [12, 4.4],
        [15, 11],
        [18, 30],
      ],
      look["road-case"],
    ),
    road(
      "highway",
      ["motorway", "trunk", "primary"],
      NEAR,
      [
        [NEAR, 0.5],
        [8, 1],
        [12, 3],
        [15, 8.6],
        [18, 26],
      ],
      look.road,
    ),
    road(
      "rail",
      ["rail"],
      11,
      [
        [11, 0.6],
        [16, 1.6],
      ],
      look.line,
    ),
    {
      ...from,
      id: "building",
      type: "fill-extrusion",
      "source-layer": "building",
      minzoom: 14.2,
      paint: {
        "fill-extrusion-color": look.build,
        "fill-extrusion-height": [
          "interpolate",
          ["linear"],
          ["zoom"],
          14.2,
          0,
          15.2,
          ["coalesce", ["get", "render_height"], 6],
        ],
        "fill-extrusion-base": 0,
        "fill-extrusion-opacity": 0.82,
      },
    },
  ];
}

export function lineLayers(look: Look): LayerSpecification[] {
  return [
    {
      id: "district-line",
      type: "line",
      source: "districts",
      minzoom: 5.8,
      maxzoom: 12,
      paint: {
        "line-color": look.line,
        "line-width": 0.7,
        "line-opacity": zoom([
          [5.8, 0],
          [6.8, 0.75],
          [12, 0.3],
        ]),
      },
    },
    {
      id: "state-line",
      type: "line",
      source: "states",
      filter: [">", ["get", "s"], 0],
      minzoom: 2.6,
      maxzoom: 13,
      paint: {
        "line-color": look.line,
        "line-width": zoom([
          [3, 0.7],
          [7, 1.5],
          [12, 2],
        ]),
        "line-opacity": zoom([
          [9, 1],
          [13, 0.4],
        ]),
      },
    },
    {
      id: "coast",
      type: "line",
      source: "outline",
      maxzoom: STREETS_FROM + 0.4,
      paint: {
        "line-color": look.border,
        "line-width": zoom([
          [1, 0.6],
          [4, 1.4],
          [8, 2.2],
        ]),
        "line-opacity": zoom([
          [STREETS_FROM - 1, 1],
          [STREETS_FROM + 0.4, 0],
        ]),
      },
    },
    {
      id: "border",
      type: "line",
      source: "border",
      layout: { "line-join": "round" },
      paint: {
        "line-color": look.border,
        "line-width": zoom([
          [1, 0.6],
          [4, 1.4],
          [8, 2.4],
          [14, 3.4],
        ]),
      },
    },
    {
      id: "chosen-line",
      type: "line",
      source: "states",
      filter: ["==", ["get", "s"], -1],
      maxzoom: 12,
      layout: { "line-join": "round" },
      paint: { "line-color": look.ink, "line-width": 2.2 },
    },
  ];
}

export function nameLayers(look: Look): LayerSpecification[] {
  const words = (colour: string) => ({
    "text-color": colour,
    "text-halo-color": look.halo,
    "text-halo-width": 1.3,
  });
  const street = { source: STREETS } as const;
  const place = (
    id: string,
    classes: readonly string[],
    minzoom: number,
    size: By,
    colour: string,
    maxzoom = 24,
  ): LayerSpecification => ({
    ...street,
    id,
    type: "symbol",
    "source-layer": "place",
    minzoom,
    maxzoom,
    filter: ["match", ["get", "class"], [...classes], true, false],
    layout: {
      "text-field": NAME,
      "text-font": FONT,
      "text-size": zoom(size),
      "text-max-width": 8,
      "text-padding": 6,
      "symbol-sort-key": ["coalesce", ["get", "rank"], 20],
    },
    paint: words(colour),
  });
  return [
    {
      ...street,
      id: "road-name",
      type: "symbol",
      "source-layer": "transportation_name",
      minzoom: 13,
      layout: {
        "symbol-placement": "line",
        "text-field": NAME,
        "text-font": FONT,
        "text-size": 11,
        "text-padding": 12,
      },
      paint: words(look["ink-2"]),
    },
    place(
      "quarter-name",
      ["suburb", "quarter", "neighbourhood", "village"],
      11.4,
      [
        [11.4, 11],
        [15, 14],
      ],
      look["ink-2"],
    ),
    place(
      "town-name",
      ["town"],
      8,
      [
        [8, 11.5],
        [13, 15],
      ],
      look["ink-2"],
      15,
    ),
    place(
      "city-name",
      ["city"],
      NEAR,
      [
        [NEAR, 12.5],
        [12, 18],
      ],
      look.ink,
      14,
    ),
    {
      id: "state-name",
      type: "symbol",
      source: "names",
      filter: ["==", ["get", "kind"], "state"],
      minzoom: 4.1,
      maxzoom: 7.6,
      layout: {
        "text-field": ["get", "name"],
        "text-font": FONT,
        "text-size": zoom([
          [4.1, 11],
          [7, 15],
        ]),
        "text-max-width": 7,
        "text-padding": 8,
      },
      paint: { ...words(look["ink-2"]) },
    },
    {
      id: "country-name",
      type: "symbol",
      source: "names",
      filter: ["==", ["get", "kind"], "country"],
      minzoom: 1.6,
      maxzoom: 6.4,
      layout: {
        "text-field": ["get", "name"],
        "text-font": FONT,
        "text-size": zoom([
          [1.6, 11],
          [5, 15],
        ]),
        "text-max-width": 7,
        "text-padding": 10,
        "symbol-sort-key": ["get", "rank"],
      },
      paint: words(look["ink-2"]),
    },
  ];
}

const nothing = {
  type: "geojson",
  data: { type: "FeatureCollection", features: [] },
} as const;

/** The style before anything is known: the sea, then the shapes as they come. */
export function baseStyle(
  look: Look,
  tone: string,
  tiles: string,
): StyleSpecification {
  return {
    version: 8,
    projection: { type: "globe" },
    sky: {
      "atmosphere-blend": zoom([
        [0, 0.5],
        [2.4, 0.28],
        [3.6, 0],
      ]),
    },
    light: { anchor: "viewport", position: [1.3, 200, 35], intensity: 0.35 },
    sources: {
      world: { ...nothing, tolerance: 0.5 },
      outline: { ...nothing, tolerance: 0.2, maxzoom: 10 },
      border: { ...nothing, tolerance: 0.2, maxzoom: 12 },
      states: { ...nothing, tolerance: 0.3, promoteId: "s" },
      districts: { ...nothing, tolerance: 0.4 },
      names: nothing,
      [STREETS]: {
        type: "vector",
        tiles: [tiles],
        minzoom: 6,
        maxzoom: 14,
      },
    },
    layers: [
      ...landLayers(look, tone),
      ...streetLayers(look),
      ...lineLayers(look),
      ...nameLayers(look),
    ],
  };
}
