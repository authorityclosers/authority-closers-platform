/**
 * The live map: MapLibre with our shapes, the streets as they come and what
 * this company has on it. It knows nothing of the page: it is told what to
 * show and says what was tapped. Loaded only when the page asks for it.
 */
import {
  Map as LiveMap,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type LayerSpecification,
  type MapGeoJSONFeature,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import { STATES } from "./map-facts";
import {
  coin,
  house,
  lookOf,
  tag,
  TAG,
  type Colour,
  type Look,
} from "./map-look";
import {
  baseStyle,
  FONT,
  heatOf,
  RISE,
  STREETS,
  STREETS_FROM,
} from "./map-style";
import { FAR, NEAR } from "./map-words";
import { names as namesFile, shape } from "./shapes";
import type { Areas } from "./topo";

export type Point = Readonly<{
  key: string;
  name: string;
  n: number;
  lat: number;
  lon: number;
}>;
export type Tag = Readonly<{
  id: string;
  /** What stands on the tag: the price, else the name. */
  words: string;
  name: string;
  lat: number;
  lon: number;
  /** 0 to 1: how tall its pillar is; null without a price. */
  tall: number | null;
  strong: boolean;
}>;
export type Shown = Readonly<{
  tone: Colour;
  points: readonly Point[];
  /** Under the tags: where your own people are, as a glow. */
  glow: readonly Point[];
  tags: readonly Tag[];
  home: Readonly<{ lat: number; lon: number }> | null;
  /** 0 to 1 for a state by its number. */
  heat: Readonly<Record<number, number>>;
}>;
export type Picked =
  | Readonly<{ kind: "place"; key: string }>
  | Readonly<{ kind: "other"; id: string }>
  | Readonly<{ kind: "state"; state: number }>
  | null;
export type View = Readonly<{
  zoom: number;
  /** As it was when this was last told; `onTurn` says it at every frame. */
  bearing: number;
  /** North is not up: the way back to it stands. */
  turned: boolean;
  tilted: boolean;
}>;
export type Chosen = Readonly<{ state?: number; other?: string; key?: string }>;
export type Scene = Readonly<{
  show(shown: Shown): void;
  choose(chosen: Chosen): void;
  repaint(): void;
  pad(room: Room): void;
  tilt(on: boolean): void;
  north(): void;
  globe(): void;
  india(duration?: number): void;
  near(step: 1 | -1): void;
  to(at: Readonly<{ lat: number; lon: number }>, zoom: number): void;
  fit(
    points: readonly Readonly<{ lat: number; lon: number }>[],
    tilt?: boolean,
  ): void;
  /** Asks for the streets once more. */
  streets(): void;
  view(): View;
  stop(): void;
}>;
export type Room = Readonly<{
  top: number;
  bottom: number;
  left: number;
  right: number;
}>;

/** All of India with its islands. */
export const INDIA: [number, number, number, number] = [68.1, 6.5, 97.5, 37.2];
const ease = (t: number) => 1 - (1 - t) ** 4;
const EMPTY: Areas = { type: "FeatureCollection", features: [] };
const VIEW_LENS_Z = 9.6;
/** How solid a risen state is, and how long it takes to show. */
const RISEN = 0.94;
const RISE_MS = 420;

const point = (
  at: Readonly<{ lat: number; lon: number }>,
  properties: Record<string, unknown>,
) => ({
  type: "Feature" as const,
  properties,
  geometry: { type: "Point" as const, coordinates: [at.lon, at.lat] },
});
const collection = <T>(features: T[]) => ({
  type: "FeatureCollection" as const,
  features,
});

/** Several in one spot stand in a ring round it, so each can be tapped. */
export function spread(tags: readonly Tag[]): Tag[] {
  const spots = new Map<string, Tag[]>();
  for (const one of tags) {
    const key = `${one.lat.toFixed(3)},${one.lon.toFixed(3)}`;
    spots.set(key, [...(spots.get(key) ?? []), one]);
  }
  return [...spots.values()].flatMap((here) =>
    here.length === 1
      ? here
      : here.map((one, n) => {
          const way = (n / here.length) * 2 * Math.PI - Math.PI / 2;
          const wide = 0.006 + 0.0012 * here.length;
          return {
            ...one,
            lat: one.lat - wide * Math.sin(way),
            lon:
              one.lon +
              (wide * Math.cos(way)) / Math.cos((one.lat * Math.PI) / 180),
          };
        }),
  );
}

const PILLAR_M = 230;
function pillar(one: Tag) {
  const wide = PILLAR_M / 111_200;
  const ring = Array.from({ length: 9 }, (_, n) => {
    const way = (n / 8) * 2 * Math.PI + Math.PI / 8;
    return [
      one.lon + (wide * Math.cos(way)) / Math.cos((one.lat * Math.PI) / 180),
      one.lat + wide * Math.sin(way),
    ];
  });
  return {
    type: "Feature" as const,
    properties: {
      id: one.id,
      tall: 260 + 1500 * (one.tall ?? 0),
      strong: one.strong,
    },
    geometry: { type: "Polygon" as const, coordinates: [ring] },
  };
}

export async function startScene({
  host,
  room,
  still,
  small,
  from,
  onPick,
  onView,
  onTurn,
  onStreets,
  onLost,
}: {
  host: HTMLElement;
  room: Room;
  /** Reduced motion: it goes there at once. */
  still: boolean;
  /** A weak phone: fewer pixels, no light round the globe. */
  small: boolean;
  from: "globe" | "india";
  onPick: (picked: Picked) => void;
  onView: (view: View) => void;
  /** Which way north is, in degrees, at every frame of a turn. */
  onTurn: (bearing: number) => void;
  onStreets: (there: boolean | null) => void;
  onLost: () => void;
}): Promise<Scene> {
  setWorkerUrl(
    new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href,
  );
  let look: Look = lookOf(host);
  let shown: Shown = {
    tone: "leads",
    points: [],
    glow: [],
    tags: [],
    home: null,
    heat: {},
  };
  let stopped = false;
  let tilted = false;
  /** The part of the map nothing stands on. */
  let clear = room;
  const scale = Math.min(window.devicePixelRatio || 1, small ? 1.5 : 2);
  const tiles = `${window.location.origin}/map-tiles/{z}/{x}/{y}`;
  const map = new LiveMap({
    container: host,
    style: baseStyle(look, look.leads, tiles),
    center: from === "globe" ? [48, 14] : [82.8, 22],
    zoom: from === "globe" ? 1.1 : 3.4,
    maxZoom: 18,
    minZoom: 0.4,
    maxPitch: 68,
    pixelRatio: scale,
    attributionControl: false,
    fadeDuration: still ? 0 : 180,
    canvasContextAttributes: { antialias: !small, powerPreference: "default" },
    locale: { "Map.Title": "Map" },
    renderWorldCopies: false,
  });
  map.setPadding(room);
  if (process.env.NODE_ENV === "development")
    // For pictures of one place at one zoom (review fixture).
    (window as { __map?: LiveMap }).__map = map;
  map.getCanvas().setAttribute("aria-hidden", "true");
  map.getCanvas().tabIndex = -1;
  map.on("webglcontextlost", () => {
    if (!stopped) onLost();
  });

  // The streets: once one tile is here the ground turns from sea to land close
  // in; until then our own shapes stand alone and nothing looks flooded.
  let streets: boolean | null = null;
  const ground = () => {
    map.setPaintProperty(
      "ground",
      "background-color",
      streets
        ? [
            "interpolate",
            ["linear"],
            ["zoom"],
            STREETS_FROM - 0.9,
            look.sea,
            STREETS_FROM - 0.3,
            look.ground,
          ]
        : look.sea,
    );
    const gone: ExpressionSpecification = streets
      ? [
          "interpolate",
          ["linear"],
          ["zoom"],
          STREETS_FROM - 0.8,
          1,
          STREETS_FROM + 0.4,
          0,
        ]
      : (["literal", 1] as unknown as ExpressionSpecification);
    map.setPaintProperty("world", "fill-opacity", gone);
    map.setPaintProperty("home", "fill-opacity", gone);
  };
  type Piece = { z: number; x: number; y: number };
  type Tiled = { state?: string; tileID: { canonical: Piece } };
  /** The pieces that didn't come, by their numbers. */
  const lost = new Map<string, Piece>();
  const nameOf = ({ z, x, y }: Piece) => `${z}/${x}/${y}`;
  map.on("sourcedata", (event) => {
    if (event.sourceId !== STREETS || !event.tile) return;
    const tile = event.tile as unknown as Tiled;
    if (tile.state !== "loaded") return;
    const found = lost.delete(nameOf(tile.tileID.canonical));
    if (streets && !(found && !lost.size)) return;
    if (!streets) {
      streets = true;
      ground();
    }
    if (!lost.size) onStreets(true);
  });
  map.on("error", (event) => {
    const { sourceId, tile } = event as { sourceId?: string; tile?: Tiled };
    if (sourceId !== STREETS) return;
    if (tile) {
      const { z, x, y } = tile.tileID.canonical;
      lost.set(nameOf({ z, x, y }), { z, x, y });
    }
    if (map.getZoom() > STREETS_FROM - 1.4) onStreets(false);
  });

  const again = () => {
    if (stopped || !lost.size) return;
    const pieces = [...lost.values()];
    lost.clear();
    onStreets(streets);
    // By their numbers: asked for all at once, a piece that failed never comes.
    map.refreshTiles(STREETS, pieces);
  };
  window.addEventListener("online", again);

  const images = () => {
    const put = (
      name: string,
      data: ImageData,
      options: Parameters<LiveMap["addImage"]>[2] = {},
    ) => {
      if (map.hasImage(name)) map.removeImage(name);
      map.addImage(name, data, { pixelRatio: scale, ...options });
    };
    for (const tone of ["leads", "customers", "ads", "others"] as const)
      put(`coin-${tone}`, coin(look, look[tone], scale));
    put("house", house(look, scale));
    const middle = TAG.width / 2;
    const stretch = {
      stretchX: [
        [TAG.side * scale, (middle - 7) * scale],
        [(middle + 7) * scale, (TAG.width - TAG.side) * scale],
      ] as [number, number][],
      stretchY: [[(TAG.stem + 14) * scale, (TAG.stem + 16) * scale]] as [
        number,
        number,
      ][],
      content: [
        10 * scale,
        (TAG.stem + 7) * scale,
        (TAG.width - 10) * scale,
        (TAG.height - 7) * scale,
      ] as [number, number, number, number],
    };
    put("tag", tag(look, look.others, scale, false), stretch);
    put("tag-strong", tag(look, look.others, scale, true), stretch);
  };

  const grown = (few: number, many: number): ExpressionSpecification => [
    "interpolate",
    ["exponential", 0.5],
    ["log10", ["max", 1, ["get", "n"]]],
    0,
    few,
    4,
    many,
  ];
  const ownLayers = (): LayerSpecification[] => [
    {
      id: "rise",
      type: "fill-extrusion",
      source: "slab",
      maxzoom: 7.4,
      layout: { visibility: "none" },
      paint: {
        "fill-extrusion-color": heatOf(look, look[shown.tone]),
        "fill-extrusion-height": RISE,
        "fill-extrusion-opacity": risen ? RISEN : 0,
        "fill-extrusion-opacity-transition": { duration: still ? 0 : RISE_MS },
      },
    },
    {
      id: "glow",
      type: "circle",
      source: "glow",
      paint: {
        "circle-color": look.leads,
        "circle-blur": 1,
        "circle-opacity": 0.3,
        "circle-radius": grown(14, 52),
      },
    },
    {
      id: "pillar",
      type: "fill-extrusion",
      source: "pillars",
      minzoom: VIEW_LENS_Z,
      paint: {
        "fill-extrusion-color": [
          "case",
          ["get", "strong"],
          look.others,
          look.quiet,
        ],
        "fill-extrusion-height": ["get", "tall"],
        "fill-extrusion-opacity": 0.86,
      },
    },
    {
      id: "coin",
      type: "symbol",
      source: "points",
      layout: {
        "icon-image": `coin-${shown.tone === "market" ? "leads" : shown.tone}`,
        "icon-size": grown(0.62, 1.25),
        "icon-allow-overlap": true,
        "text-field": ["get", "words"],
        "text-font": FONT,
        "text-size": grown(11.5, 17),
        "text-allow-overlap": true,
        "text-offset": [0, 0.04],
        "symbol-sort-key": ["-", 0, ["get", "n"]],
      },
      paint: { "text-color": look["on-tone"] },
    },
    {
      id: "coin-name",
      type: "symbol",
      source: "points",
      minzoom: 5.4,
      filter: ["!", ["has", "point_count"]],
      layout: {
        "text-field": ["get", "name"],
        "text-font": FONT,
        "text-size": 13,
        "text-anchor": "top",
        "text-radial-offset": grown(1.5, 2.6),
        "text-optional": true,
        "text-max-width": 8,
      },
      paint: {
        "text-color": look.ink,
        "text-halo-color": look.halo,
        "text-halo-width": 1.5,
      },
    },
    {
      id: "crowd",
      type: "symbol",
      source: "others",
      filter: ["has", "point_count"],
      layout: {
        "icon-image": "coin-others",
        "icon-size": 0.8,
        "icon-allow-overlap": true,
        "text-field": ["get", "point_count"],
        "text-font": FONT,
        "text-size": 13,
        "text-allow-overlap": true,
      },
      paint: { "text-color": look["on-tone"] },
    },
    {
      id: "tag",
      type: "symbol",
      source: "others",
      filter: ["!", ["has", "point_count"]],
      layout: {
        "icon-image": ["case", ["get", "strong"], "tag-strong", "tag"],
        "icon-text-fit": "both",
        "icon-allow-overlap": true,
        "text-allow-overlap": true,
        "text-field": ["get", "words"],
        "text-font": FONT,
        "text-size": 13,
        "text-max-width": 9,
        "text-anchor": "top",
        "text-offset": [0, 1.15],
      },
      paint: {
        "text-color": ["case", ["get", "strong"], look["on-tone"], look.ink],
      },
    },
    {
      id: "house",
      // Far out it would cover the coin of its own city.
      minzoom: 8.6,
      type: "symbol",
      source: "house",
      layout: {
        "icon-image": "house",
        "icon-size": 0.72,
        "icon-allow-overlap": true,
      },
    },
  ];

  const own = () => {
    const empty = { type: "geojson", data: collection([]) } as const;
    map.addSource("points", {
      type: "geojson",
      data: collection([]),
      cluster: true,
      clusterRadius: 52,
      clusterMaxZoom: 9,
      clusterProperties: { n: ["+", ["get", "n"]] },
    });
    map.addSource("others", {
      type: "geojson",
      data: collection([]),
      cluster: true,
      clusterRadius: 46,
      clusterMaxZoom: 9,
    });
    // The states once more with calmer edges: walls of every bay would flicker.
    map.addSource("slab", { ...empty, tolerance: 0.9, promoteId: "s" });
    map.addSource("glow", empty);
    map.addSource("pillars", empty);
    map.addSource("house", empty);
    images();
    // Under the names of the streets' map, so a number never hides behind one.
    for (const layer of ownLayers())
      map.addLayer(layer, layer.type === "symbol" ? undefined : "road-name");
  };

  const words: ExpressionSpecification = [
    "case",
    [">=", ["get", "n"], 100_000],
    [
      "concat",
      ["to-string", ["/", ["round", ["/", ["get", "n"], 10_000]], 10]],
      "L",
    ],
    [">=", ["get", "n"], 1000],
    [
      "concat",
      ["to-string", ["/", ["round", ["/", ["get", "n"], 100]], 10]],
      "k",
    ],
    ["to-string", ["get", "n"]],
  ];
  const data = (name: string, value: unknown) =>
    (map.getSource(name) as GeoJSONSource | undefined)?.setData(
      value as Parameters<GeoJSONSource["setData"]>[0],
    );
  const heat = () => {
    for (const key of Object.keys(STATES)) {
      const id = Number(key);
      for (const source of ["states", "slab"])
        map.setFeatureState({ source, id }, { v: shown.heat[id] ?? 0 });
    }
  };
  const fill = () => {
    const tone = look[shown.tone];
    map.setPaintProperty("states", "fill-color", heatOf(look, tone));
    map.setPaintProperty("rise", "fill-extrusion-color", heatOf(look, tone));
    map.setLayoutProperty(
      "coin",
      "icon-image",
      `coin-${shown.tone === "market" ? "leads" : shown.tone}`,
    );
    map.setLayoutProperty("coin", "text-field", words);
    data(
      "points",
      collection(
        shown.points.map((one) =>
          point(one, { key: one.key, name: one.name, n: one.n }),
        ),
      ),
    );
    data("glow", collection(shown.glow.map((one) => point(one, { n: one.n }))));
    const tags = spread(shown.tags);
    data(
      "others",
      collection(
        tags.map((one) =>
          point(one, { id: one.id, words: one.words, strong: one.strong }),
        ),
      ),
    );
    data(
      "pillars",
      collection(tags.filter((one) => one.tall !== null).map(pillar)),
    );
    data("house", collection(shown.home ? [point(shown.home, {})] : []));
    heat();
  };

  let risen = false;
  let sinks = 0;
  let warm = false;
  /** The first time costs a slow phone a third of a second: that is spent while
   *  the map rests, with the states drawn too faintly to be seen. */
  const warmUp = () => {
    if (warm || stopped || still) return;
    if (map.isMoving() || map.getZoom() > 5) return;
    warm = true;
    map.setLayoutProperty("rise", "visibility", "visible");
    map.setPaintProperty("rise", "fill-extrusion-opacity", 0.003);
    map.once("idle", () => {
      if (stopped || risen) return;
      map.setPaintProperty("rise", "fill-extrusion-opacity", 0);
      map.setLayoutProperty("rise", "visibility", "none");
    });
  };
  /** The states stand up out of the map, or go back into it. They are built once,
   *  at their full height, and only shown: as the map leans over, their walls come
   *  into sight by themselves. A height changed at every frame would have all of
   *  them built again each time. */
  const rise = (up: boolean) => {
    if (risen === up) return;
    risen = up;
    warm = true;
    window.clearTimeout(sinks);
    if (up) map.setLayoutProperty("rise", "visibility", "visible");
    map.setPaintProperty("rise", "fill-extrusion-opacity", up ? RISEN : 0);
    if (!up)
      sinks = window.setTimeout(
        () => {
          if (!stopped) map.setLayoutProperty("rise", "visibility", "none");
        },
        still ? 0 : RISE_MS + 80,
      );
  };

  // ---- Where it looks ----
  type Goal = Omit<Parameters<LiveMap["easeTo"]>[0], "padding" | "duration">;
  /** The move under way. The slab may come up in the middle of it: then it goes
   *  on to the same place, seen in the room that is left. `stays`: that place is
   *  kept in sight after it has landed too (India), until a hand moves the map. */
  let going: Readonly<{
    goal: () => Goal;
    how: "ease" | "fly";
    lands: number;
    stays: boolean;
  }> | null = null;
  const go = (goal: Goal, how: "ease" | "fly", duration: number) => {
    const all = { ...goal, padding: clear };
    if (still) map.jumpTo(all);
    else if (how === "fly")
      map.flyTo({ ...all, duration, curve: 1.35, easing: ease });
    else map.easeTo({ ...all, duration, easing: ease });
  };
  const move = (
    goal: Goal | (() => Goal),
    duration = 900,
    { how = "ease" as "ease" | "fly", stays = false } = {},
  ) => {
    const made = typeof goal === "function" ? goal : () => goal;
    going = { goal: made, how, lands: performance.now() + duration, stays };
    go(made(), how, duration);
  };
  /** A box in the room the slab leaves; `most`: never nearer than this. */
  const around = (
    box: [number, number, number, number],
    most: number,
    side = 18,
  ): Goal => {
    const camera = map.cameraForBounds(box, {
      // Room for a price tag at each side, and for the keys at the right.
      padding: {
        top: clear.top + 18,
        bottom: clear.bottom + 18,
        left: clear.left + side,
        right: clear.right + side * 1.6,
      },
      absolutePadding: true,
      maxZoom: most,
    });
    return camera
      ? { center: camera.center, zoom: camera.zoom }
      : { center: [82.8, 22], zoom: 3.4 };
  };
  const india = (): Goal => {
    const { center, zoom = 3.4 } = around(INDIA, 6);
    // Small as the room may be, it is India and not the globe.
    return { center, zoom: Math.max(FAR + 0.05, zoom), ...lean(3.4) };
  };
  /** Far out a little is enough: more would show mostly sky. */
  const lean = (zoom: number) => ({
    pitch: tilted ? (zoom < 5 ? 40 : 54) : 0,
    bearing: tilted ? -12 : 0,
  });

  // ---- What was tapped ----
  const TAPS = ["house", "tag", "crowd", "coin", "coin-name", "pillar"];
  const tapped = (x: number, y: number): MapGeoJSONFeature | undefined => {
    const layers = TAPS.filter((id) => map.getLayer(id));
    const exact = map.queryRenderedFeatures([x, y], { layers });
    return (
      exact[0] ??
      map.queryRenderedFeatures(
        [
          [x - 12, y - 12],
          [x + 12, y + 12],
        ],
        { layers },
      )[0]
    );
  };
  map.on("click", async ({ point: { x, y } }) => {
    const hit = tapped(x, y);
    if (hit) {
      const at = (hit.geometry as { coordinates: [number, number] })
        .coordinates;
      const cluster = hit.properties.cluster_id as number | undefined;
      if (cluster !== undefined) {
        const source = map.getSource(hit.source) as GeoJSONSource;
        const zoom = await source
          .getClusterExpansionZoom(cluster)
          .catch(() => map.getZoom() + 2);
        if (!stopped) move({ center: at, zoom: Math.min(zoom + 0.4, 12) }, 700);
      } else if (hit.layer.id === "tag" || hit.layer.id === "pillar")
        onPick({ kind: "other", id: String(hit.properties.id) });
      else if (hit.layer.id !== "house")
        onPick({ kind: "place", key: String(hit.properties.key) });
      return;
    }
    if (map.getZoom() < 7.4) {
      const layers = tilted ? ["rise", "states"] : ["states"];
      const state = map.queryRenderedFeatures([x, y], { layers })[0];
      const id = Number(state?.properties.s ?? 0);
      if (id > 0) return onPick({ kind: "state", state: id });
    }
    onPick(null);
  });
  map.on("mousemove", ({ point: { x, y } }) => {
    map.getCanvas().style.cursor = tapped(x, y) ? "pointer" : "";
  });

  const view = (): View => ({
    zoom: map.getZoom(),
    bearing: map.getBearing(),
    turned: Math.abs(map.getBearing()) > 1,
    tilted,
  });
  let told = "";
  const tell = () => {
    const now = view();
    // Only what the page draws differently for: a move is never slowed by it.
    const key = [now.zoom < FAR, now.zoom > NEAR, now.turned, tilted].join();
    if (key !== told) {
      told = key;
      onView(now);
    }
  };
  // A finger or a wheel: from here on the map stands where it was put.
  map.on("movestart", (event) => {
    if ((event as { originalEvent?: Event }).originalEvent) going = null;
  });
  map.on("moveend", tell);
  map.on("zoom", tell);
  map.on("rotate", () => {
    onTurn(map.getBearing());
    tell();
  });

  let districts: Promise<void> | null = null;
  const nearIn = () => {
    if (districts || map.getZoom() < 5.4) return;
    districts = shape("districts")
      .then((found) => {
        if (!stopped) data("districts", found);
      })
      .catch(() => {
        districts = null; // asked again at the next move
      });
  };
  map.on("moveend", nearIn);

  const stop = () => {
    stopped = true;
    window.clearTimeout(sinks);
    window.removeEventListener("online", again);
    map.remove();
  };
  const begin = async () => {
    await new Promise<void>((resolve, reject) => {
      map.once("style.load", () => resolve());
      window.setTimeout(
        () => reject(new Error("the map did not start")),
        20_000,
      );
    });
    own();
    ground();
    return Promise.all([
      shape("world").catch(() => EMPTY),
      shape("states"),
      shape("outline"),
      shape("border"),
      namesFile(),
    ]);
  };
  const [world, states, outline, border, names] = await begin().catch(
    (error: unknown) => {
      stop(); // nothing of it stays below the flat map, or the next try
      throw error;
    },
  );
  data("world", world);
  data("states", states);
  data("slab", states);
  data("outline", outline);
  data("border", border);
  data(
    "names",
    collection([
      ...names.countries.map(([name, lon, lat, rank]) =>
        point({ lat, lon }, { kind: "country", name, rank }),
      ),
      ...names.states.map(([id, lon, lat]) =>
        point({ lat, lon }, { kind: "state", name: STATES[id]?.name ?? "" }),
      ),
    ]),
  );
  heat();
  await new Promise<void>((resolve) => {
    map.once("idle", () => resolve());
    window.setTimeout(resolve, 4_000);
  });

  // It turns to India first, then rests.
  window.setTimeout(warmUp, 2600);

  const scene: Scene = {
    show(next) {
      shown = next;
      fill();
    },
    choose({ state = -1 }) {
      map.setFilter("chosen-line", ["==", ["get", "s"], state]);
    },
    repaint() {
      look = lookOf(host);
      images();
      const made = baseStyle(look, look[shown.tone], "").layers;
      for (const layer of [...made, ...ownLayers()])
        for (const [name, value] of Object.entries(layer.paint ?? {}))
          map.setPaintProperty(layer.id, name as never, value as never);
      ground();
      fill();
    },
    pad(next) {
      clear = next;
      const left = going ? going.lands - performance.now() : 0;
      if (going && (going.stays || left > 0))
        go(going.goal(), going.how, Math.max(320, left));
      else go({}, "ease", 320);
    },
    tilt(on) {
      tilted = on;
      rise(on);
      if (going?.stays) scene.india(800);
      else move(lean(map.getZoom()), 800);
      tell();
    },
    north: () => move({ bearing: 0 }, 420),
    globe() {
      tilted = false;
      rise(false);
      move({ center: [79, 16], zoom: 1.2, pitch: 0, bearing: 0 }, 1500);
    },
    india: (duration = 1400) => move(india, duration, { stays: true }),
    near: (step) => move({ zoom: map.getZoom() + step }, 320),
    to(at, zoom) {
      const from = map.getCenter();
      const far = Math.hypot(from.lng - at.lon, from.lat - at.lat);
      // As long as the way is: a street away or from the other end of India.
      const takes = Math.min(
        2000,
        500 + 150 * Math.abs(zoom - map.getZoom()) + 90 * Math.sqrt(100 * far),
      );
      move({ center: [at.lon, at.lat], zoom }, takes, { how: "fly" });
    },
    fit(points, tilt) {
      if (!points.length) return scene.india();
      if (tilt !== undefined && tilt !== tilted) {
        tilted = tilt;
        rise(tilt);
      }
      const leans =
        tilt === undefined
          ? {}
          : { pitch: tilt ? 52 : 0, bearing: tilt ? -16 : 0 };
      const lons = points.map((one) => one.lon);
      const lats = points.map((one) => one.lat);
      const box: [number, number, number, number] = [
        Math.min(...lons),
        Math.min(...lats),
        Math.max(...lons),
        Math.max(...lats),
      ];
      move(() => ({ ...around(box, 11.6, 44), ...leans }), 1400);
    },
    streets: again,
    view,
    stop,
  };
  return scene;
}
