/**
 * The month as stairs, in numbers: one step a day, how high each stands, what
 * it is made of, and where it falls on the screen. The flat drawing
 * (hero-month.tsx) and the 3D (hero-month-scene.ts) both stand on this, so one
 * can take the other's place without anything moving.
 */
import type { HeroData, HeroMonth } from "./hero-types";
import type { Money } from "./money-math";

/** won: money that came. coming, slipping: what can carry the day up to its
 *  line. open: nobody can yet. */
export type StepKind = "won" | "coming" | "slipping" | "open";

export type Step = {
  /** The day of the month. */
  day: number;
  /** Its parts from the ground up, in rupees: where each ends. */
  parts: readonly { kind: StepKind; to: number }[];
};

export type Stairs = {
  steps: readonly Step[];
  /** The height of the last step, in rupees. */
  top: number;
  /** How many steps are behind us; the first of each kind to come. */
  past: number;
  firstComing: number | null;
  firstSlipping: number | null;
  reached: boolean;
};

export function stairsOf(month: HeroMonth, money: Money | null): Stairs | null {
  const { won, target, days, today } = month;
  const coming = money?.coming.worth ?? 0;
  const slipping = money?.slipping.worth ?? 0;
  const reached = target !== null && won >= target;
  // Without a target, or past it, the stairs go on to what can still come.
  const top =
    target !== null && !reached ? target : won + coming || slipping || won;
  if (top <= 0) return null;
  const past = Math.min(days, Math.max(1, today)) - 1;
  const left = days - past;
  const daily = month.daily;
  const steps: Step[] = [];
  for (let day = 1; day <= past; day += 1)
    steps.push({
      day,
      parts: [
        {
          kind: "won",
          // Without the days, they rise evenly to what is won.
          to: daily
            ? (daily[Math.min(day, daily.length) - 1] ?? won)
            : (won * day) / past,
        },
      ],
    });
  const before = steps.at(-1)?.parts[0]?.to ?? 0;
  const each = (top - won) / left;
  let nComing = each > 0 ? Math.min(left, Math.round(coming / each)) : left;
  if (coming > 0 && nComing === 0) nComing = 1;
  let nSlipping =
    each > 0
      ? Math.min(left - nComing, Math.max(0, Math.ceil(slipping / each - 0.25)))
      : 0;
  // Near the end a step is taller than either: it is cut where each ends.
  const cut = left < 3 && !reached && target !== null;
  if (cut) {
    nComing = coming > 0 ? 1 : 0;
    nSlipping = 0;
  }
  for (let index = 0; index < left; index += 1) {
    const line = won + each * (index + 1);
    const parts: { kind: StepKind; to: number }[] = [];
    // What came today stands on today's step.
    if ((index === 0 && won > before) || cut)
      parts.push({ kind: "won", to: won });
    if (cut) {
      let at = won;
      for (const [kind, end] of [
        ["coming", won + coming],
        ["slipping", won + coming + slipping],
        ["open", top],
      ] as const) {
        const to = Math.min(line, end);
        if (to > at + top * 0.004) {
          parts.push({ kind, to });
          at = to;
        }
      }
    } else
      parts.push({
        kind:
          index < nComing
            ? "coming"
            : index < nComing + nSlipping
              ? "slipping"
              : "open",
        to: Math.max(line, won),
      });
    steps.push({ day: past + 1 + index, parts });
  }
  return {
    steps,
    top,
    past,
    firstComing: coming > 0 && nComing ? past : null,
    firstSlipping: cut
      ? slipping > 0
        ? past
        : null
      : nSlipping
        ? past + nComing
        : null,
    reached,
  };
}

/** Whether the month has anything to say. */
export const monthSays = (data: HeroData): boolean =>
  data.month !== null &&
  (data.month.target !== null ||
    data.month.won > 0 ||
    (data.money?.coming.worth ?? 0) > 0);

/* ---------- Where it stands ---------- */

/** The ground, far under the picture's edge; a step's width and depth. */
export const GROUND = -9;
export const STEP_WIDE = 0.97;
/** So many steps stand on a phone's screen; today and what is won before it are
 *  always among them. */
const ON_PHONE = 14;
const BEFORE_TODAY = 2;

export type View = {
  /** The camera, what it looks at, and its opening up and down (degrees). */
  eye: readonly [number, number, number];
  to: readonly [number, number, number];
  fov: number;
  /** The highest step, and how deep all are. */
  up: number;
  depth: number;
  /** From one step to the next: closer early in a month on a phone, where the
   *  days still to come would push today off the screen. */
  pitch: number;
};

/** Where a step's middle is. The last one never moves. */
export const stepAt = (index: number, steps: number, { pitch }: View) =>
  steps - 1 - (steps - 1 - index) * pitch;

type Point = readonly [number, number, number];

/** A point of the scene on a screen of this size, as the 3D camera sees it. */
export function onScreen(
  view: View,
  width: number,
  height: number,
  [px, py, pz]: Point,
): { x: number; y: number } {
  const [ex, ey, ez] = view.eye;
  const d = [view.to[0] - ex, view.to[1] - ey, view.to[2] - ez] as const;
  const far = Math.hypot(...d);
  const f = [d[0] / far, d[1] / far, d[2] / far] as const;
  // Right is the way ahead turned by the sky's: up is (0, 1, 0).
  const flat = Math.hypot(f[0], f[2]);
  const r = [-f[2] / flat, 0, f[0] / flat] as const;
  const u = [
    r[1] * f[2] - r[2] * f[1],
    r[2] * f[0] - r[0] * f[2],
    r[0] * f[1] - r[1] * f[0],
  ] as const;
  const v = [px - ex, py - ey, pz - ez] as const;
  const dot = (a: Point) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
  const open = Math.tan((view.fov * Math.PI) / 360) * dot(f);
  return {
    x: ((dot(r) / (open * (width / height)) + 1) / 2) * width,
    y: ((1 - dot(u) / open) / 2) * height,
  };
}

/** The camera for this many steps on a screen of this size: the last step
 *  stands a fixed way from the right edge, on every width. */
export function viewOf(
  steps: number,
  width: number,
  height: number,
  wide: boolean,
  /** The days behind us. */
  past = steps,
): View {
  const seen = steps - Math.max(0, past - BEFORE_TODAY);
  const pitch = wide ? 1 : Math.min(1, ON_PHONE / seen);
  const edgeAt = steps - 1 + (STEP_WIDE * pitch) / 2;
  const meant = wide ? 1360 / 552 : 390 / 376;
  const aspect = width / height;
  // Narrower than it was drawn for: a step back, nothing is cut.
  const fov =
    (Math.atan(Math.tan((12 * Math.PI) / 180) * Math.max(1, meant / aspect)) *
      360) /
    Math.PI;
  const end = steps - 7;
  const at = (dx: number): View =>
    wide
      ? {
          eye: [end - 15 + dx, 12.5, 35],
          to: [end - 8.6 + dx, 3.6, 0],
          fov,
          up: 9.6,
          depth: 8,
          pitch,
        }
      : {
          eye: [end - 9.5 + dx, 12.5, 34],
          to: [end + 0.9 + dx, 4.4, 0],
          fov,
          up: 10,
          depth: 7,
          pitch,
        };
  const gap = wide ? Math.min(96, width * 0.06) : 6;
  let [low, high] = [-14, 14];
  for (let round = 0; round < 22; round += 1) {
    const mid = (low + high) / 2;
    const view = at(mid);
    const edge = onScreen(view, width, height, [
      edgeAt,
      view.up,
      -view.depth / 2,
    ]);
    const front = onScreen(view, width, height, [
      edgeAt,
      view.up,
      view.depth / 2,
    ]);
    // The camera further right: the stairs further left.
    if (Math.max(edge.x, front.x) > width - gap) low = mid;
    else high = mid;
  }
  return at(high);
}

/** How high an amount stands. */
export const heightOf = (value: number, stairs: Stairs, view: View) =>
  (Math.max(0, value) / stairs.top) * view.up;

export type Places = {
  /** Where the first step of each kind begins, from the left. */
  coming: number | null;
  slipping: number | null;
  /** Over the last step. */
  top: { x: number; y: number };
};

/** Where the figures stand: each under its own part of the stairs. */
export function placesOf(
  stairs: Stairs,
  view: View,
  width: number,
  height: number,
): Places {
  const from = (index: number | null) =>
    index === null
      ? null
      : onScreen(view, width, height, [
          stepAt(index, stairs.steps.length, view) - view.pitch / 2,
          heightOf(0, stairs, view),
          view.depth / 2,
        ]).x;
  return {
    coming: from(stairs.firstComing),
    slipping: from(stairs.firstSlipping),
    top: onScreen(view, width, height, [
      stairs.steps.length - 1,
      view.up,
      -view.depth / 2,
    ]),
  };
}

export type Face = {
  key: string;
  kind: StepKind;
  side: "front" | "top" | "left";
  points: string;
  /** 0 at the first step, 1 at the last. */
  along: number;
};

/** The stairs as flat shapes, the furthest first. */
export function facesOf(
  stairs: Stairs,
  view: View,
  width: number,
  height: number,
): Face[] {
  const half = (STEP_WIDE * view.pitch) / 2;
  const z = view.depth / 2;
  const count = stairs.steps.length;
  const order = stairs.steps
    .map((step, index) => ({ step, index, at: stepAt(index, count, view) }))
    .sort(
      (a, b) => Math.abs(b.at - view.eye[0]) - Math.abs(a.at - view.eye[0]),
    );
  const shape = (...points: Point[]) =>
    points
      .map((point) => {
        const { x, y } = onScreen(view, width, height, point);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  return order.flatMap(({ step, index, at }) => {
    let from = GROUND;
    return step.parts.flatMap(({ kind, to }, part) => {
      const top = heightOf(to, stairs, view) + 0.12;
      const low = from;
      from = top;
      const [l, r] = [at - half, at + half];
      const face = (side: Face["side"], points: string): Face => ({
        key: `${step.day}-${part}-${side}`,
        kind,
        side,
        points,
        along: count > 1 ? index / (count - 1) : 1,
      });
      // The side turned to the camera.
      const near = at > view.eye[0] ? l : r;
      return [
        face(
          "left",
          shape(
            [near, low, -z],
            [near, top, -z],
            [near, top, z],
            [near, low, z],
          ),
        ),
        face(
          "top",
          shape([l, top, -z], [r, top, -z], [r, top, z], [l, top, z]),
        ),
        face(
          "front",
          shape([l, low, z], [l, top, z], [r, top, z], [r, low, z]),
        ),
      ];
    });
  });
}
