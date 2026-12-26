/**
 * One struck coin of "Money in your leads": a raised rim, a sunk field, a ₹ that
 * stands up from both faces, and a milled edge, as one shape of about 1,900
 * triangles. The corners' colour says bright metal or the darker sunk parts.
 */
import { BufferGeometry, Float32BufferAttribute } from "three";

import { R, T } from "./money-coins-vessel";

type Point = readonly [number, number, number];
type Four<X> = readonly [X, X, X, X];

const ROUND = 40;

export function coinShape(): BufferGeometry {
  const place: number[] = [];
  const facing: number[] = [];
  const tone: number[] = [];
  const quad = ([a, b, c, d]: Four<Point>, n: Four<Point>, k: Four<number>) => {
    for (const [points, at] of [
      [
        [a, b, c],
        [0, 1, 2],
      ],
      [
        [a, c, d],
        [0, 2, 3],
      ],
    ] as const) {
      points.forEach((point) => place.push(...point));
      at.forEach((i) => {
        facing.push(...n[i as 0]);
        tone.push(k[i as 0], k[i as 0], k[i as 0]);
      });
    }
  };
  // The turned part, from the middle out: radius, height, slope out, tone.
  const field = T * 0.62;
  const ring = [
    [0, field, 0, 0.46],
    [R * 0.7, field, 0, 0.5],
    [R * 0.78, field, 0, 0.2],
    [R * 0.82, T, -1.1, 0.9],
    [R * 0.83, T, 0, 1],
    [R * 0.93, T, 0, 1],
    [R * 0.985, T * 0.72, 1.4, 1.05],
    [R, T * 0.5, 6, 0.9],
  ] as const;
  const at = (r: number, z: number, i: number): Point => {
    const a = (i / ROUND) * Math.PI * 2;
    return [Math.cos(a) * r, Math.sin(a) * r, z];
  };
  const way = (slope: number, i: number, s: number): Point => {
    const a = (i / ROUND) * Math.PI * 2;
    const long = Math.hypot(1, slope);
    return [
      (Math.cos(a) * slope) / long,
      (Math.sin(a) * slope) / long,
      s / long,
    ];
  };
  for (const s of [1, -1])
    for (let k = 0; k + 1 < ring.length; k += 1)
      for (let i = 0; i < ROUND; i += 1) {
        const [r0, z0, n0, t0] = ring[k]!;
        const [r1, z1, n1, t1] = ring[k + 1]!;
        const [e, f] = s > 0 ? [i, i + 1] : [i + 1, i];
        quad(
          [
            at(r0, z0 * s, e),
            at(r1, z1 * s, e),
            at(r1, z1 * s, f),
            at(r0, z0 * s, f),
          ],
          [way(n0, e, s), way(n1, e, s), way(n1, f, s), way(n0, f, s)],
          [t0, t1, t1, t0],
        );
      }
  // The milled edge: every other flute in shade.
  for (let i = 0; i < ROUND; i += 1) {
    const z = T * 0.5;
    const k = i % 2 ? 0.34 : 1;
    quad(
      [at(R, z, i), at(R, -z, i), at(R, -z, i + 1), at(R, z, i + 1)],
      [way(9, i, 0), way(9, i, 0), way(9, i + 1, 0), way(9, i + 1, 0)],
      [k, k, k, k],
    );
  }
  // The sign, as strokes with sloped sides.
  const S = R * 0.98;
  const bowl = Array.from({ length: 10 }, (_, i) => {
    const a = Math.PI / 2 - (i / 9) * Math.PI;
    return [-0.06 + Math.cos(a) * 0.27, 0.215 + Math.sin(a) * 0.245] as const;
  });
  const strokes: (readonly (readonly [number, number])[])[] = [
    [
      [-0.36, 0.46],
      [0.36, 0.46],
    ],
    [
      [-0.36, 0.215],
      [0.36, 0.215],
    ],
    [[-0.3, 0.46], ...bowl, [-0.34, -0.03]],
    [
      [-0.27, -0.03],
      [0.2, -0.54],
    ],
  ];
  const wide = 0.058 * S;
  const slope = 0.036 * S;
  for (const s of [1, -1])
    for (const line of strokes) {
      const pts = line.map(([x, y]) => [x * S * s, (y + 0.03) * S] as const);
      const out = pts.map((_, i) => {
        const a = pts[Math.max(0, i - 1)]!;
        const b = pts[Math.min(pts.length - 1, i + 1)]!;
        const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [-(b[1] - a[1]) / long, (b[0] - a[0]) / long] as const;
      });
      const top = T * 1.02 * s;
      const low = field * s;
      const point = (i: number, w: number, z: number): Point => [
        pts[i]![0] + out[i]![0] * w,
        pts[i]![1] + out[i]![1] * w,
        z,
      ];
      const face = (
        p: Four<Point>,
        n: Point,
        k: Four<number>,
        turned: boolean,
      ) => {
        const [a, b, c, d] = p;
        const [e, f, g, h] = k;
        if (turned) quad([d, c, b, a], [n, n, n, n], [h, g, f, e]);
        else quad(p, [n, n, n, n], k);
      };
      for (let i = 0; i + 1 < pts.length; i += 1) {
        face(
          [
            point(i, -wide, top),
            point(i + 1, -wide, top),
            point(i + 1, wide, top),
            point(i, wide, top),
          ],
          [0, 0, s],
          [1.12, 1.12, 1.12, 1.12],
          s < 0,
        );
        for (const e of [1, -1])
          face(
            [
              point(i, e * wide, top),
              point(i + 1, e * wide, top),
              point(i + 1, e * (wide + slope), low),
              point(i, e * (wide + slope), low),
            ],
            [out[i]![0] * e * 0.8, out[i]![1] * e * 0.8, s * 0.6],
            [0.3, 0.3, 0, 0],
            e * s < 0,
          );
      }
    }
  const shape = new BufferGeometry();
  shape.setAttribute("position", new Float32BufferAttribute(place, 3));
  shape.setAttribute("normal", new Float32BufferAttribute(facing, 3));
  shape.setAttribute("color", new Float32BufferAttribute(tone, 3));
  return shape;
}
