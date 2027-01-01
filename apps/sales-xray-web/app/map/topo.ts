/** TopoJSON back to GeoJSON: the shapes travel at a third of the size. Only what
 *  scripts/map makes: quantized, one layer in a file. */
export type Pair = [number, number];
type Shape = Readonly<{
  type: string;
  arcs?: unknown;
  properties?: Record<string, unknown>;
}>;
type Topology = Readonly<{
  transform: { scale: Pair; translate: Pair };
  arcs: readonly (readonly (readonly number[])[])[];
  objects: Record<string, { geometries?: Shape[] } & Shape>;
}>;
export type Area = {
  type: "Feature";
  properties: Record<string, unknown>;
  geometry:
    | { type: "Polygon"; coordinates: Pair[][] }
    | { type: "MultiPolygon"; coordinates: Pair[][][] }
    | { type: "MultiLineString"; coordinates: Pair[][] }
    | { type: "LineString"; coordinates: Pair[] };
};
type Kind = Area["geometry"]["type"];
export type Areas = { type: "FeatureCollection"; features: Area[] };

export function areasOf(topology: Topology): Areas {
  const { scale, translate } = topology.transform;
  const known = topology.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]): Pair => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
  const ring = (arcs: readonly number[]): Pair[] => {
    const all: Pair[] = [];
    for (const at of arcs) {
      const line = at < 0 ? [...known[~at]].reverse() : known[at];
      for (let n = all.length ? 1 : 0; n < line.length; n++) all.push(line[n]);
    }
    return all;
  };
  const object = Object.values(topology.objects)[0];
  const features: Area[] = [];
  for (const shape of object.geometries ?? [object]) {
    if (!shape.arcs) continue;
    const { type, arcs } = shape as { type: Kind; arcs: unknown };
    const lines = (all: unknown) => (all as number[][]).map(ring);
    const geometry: Area["geometry"] =
      type === "LineString"
        ? { type, coordinates: ring(arcs as number[]) }
        : type === "MultiPolygon"
          ? { type, coordinates: (arcs as number[][][]).map(lines) }
          : { type, coordinates: lines(arcs) };
    features.push({
      type: "Feature",
      properties: { ...shape.properties },
      geometry,
    });
  }
  return { type: "FeatureCollection", features };
}
