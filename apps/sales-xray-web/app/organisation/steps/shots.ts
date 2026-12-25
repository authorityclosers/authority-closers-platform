/**
 * Where everybody stands: the team on three glass steps, the higher the more
 * a person may do. Plain sums for the picture (people-picture.tsx draws them,
 * flat or in 3D), so every state can be tested without a screen.
 */
export type PlateState = "ok" | "need" | "off" | "empty";
export type PlateTone = "info" | "good" | "calls" | "action" | "problem";
export type StepNumber = 0 | 1 | 2;

/** Somebody to stand on a step. */
export type Standing = Readonly<{
  id: string;
  name: string;
  step: StepNumber;
  st: PlateState;
  tone: PlateTone;
  /** One true thing about their day, or nothing. */
  line?: string;
  photo?: string | null;
  you?: boolean;
}>;

export type Plate = Readonly<{
  /** The same key is the same plate: it glides to its new place. */
  k: string;
  /** Whom a tap opens. */
  id?: string;
  name?: string;
  line?: string;
  st: PlateState;
  tone: PlateTone;
  photo?: string | null;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  /** Size of the whole plate; 1 as drawn. */
  s?: number;
  /** Corner, as a part of the width. */
  r?: number;
  /** Thickness. */
  d?: number;
  /** Only the initials. */
  mini?: boolean;
  /** A lead or a call, not a person. */
  lead?: boolean;
  /** Brighter at the edge: the one that moves. */
  edge?: boolean;
}>;

type Point = readonly [number, number, number];
export type Camera = Readonly<{
  at: Point;
  to: Point;
  fov: number;
  /** Height over width of the picture this view was drawn for. */
  ratio: number;
}>;

export type Shot = Readonly<{
  plates: readonly Plate[];
  cam: Camera;
  /** How bright each step is, lowest first. */
  lit: readonly [number, number, number];
  /** Each step's own word; "|" breaks the line, "" says nothing. */
  names: readonly [string, string, string];
  counts?: readonly [string, string, string];
  /** The lowest step comes this much further forward. */
  front?: number;
}>;

/** One step up, and one step back. */
export const RISE = 1.36;
export const DEEP = 2.15;
/** The steps' width. */
export const WIDE = 13;

const NAMES = ["Sells", "Leads|the team", "Owner"] as const;
const PHONE = 390;
const DESK = 824 / 919;

/** More than this and most stand as small plates. */
export const isMany = (people: readonly unknown[]) => people.length > 9;

/** The whole of it: all three steps. */
export function allSteps(wide: boolean, o: { y?: number; fov?: number } = {}) {
  return wide
    ? ({
        at: [-3.4, 7.8, 22],
        to: [0, 1.75, -1.6],
        fov: o.fov ?? 17.6,
        ratio: DESK,
      } satisfies Camera)
    : ({
        at: [-2.4, 7.6, 21],
        to: [0.02, o.y ?? 2.12, -1.6],
        fov: o.fov ?? 18,
        ratio: 404 / PHONE,
      } satisfies Camera);
}

/** Close to one person. */
export function oneStep(wide: boolean, o: { y?: number; fov?: number } = {}) {
  return wide
    ? ({
        at: [-2.2, 4.8 + ((o.y ?? 1.42) - 1.42) * 0.9, 18],
        to: [0.1, 1.9 + ((o.y ?? 1.42) - 1.42) * 0.9, -0.8],
        fov: o.fov ?? 18,
        ratio: DESK,
      } satisfies Camera)
    : ({
        at: [-1.4, 4.4, 17],
        to: [0.02, o.y ?? 1.42, -0.4],
        fov: o.fov ?? 14.4,
        ratio: 304 / PHONE,
      } satisfies Camera);
}

/** The camera for the picture's own shape: nobody is cut at the side. */
export function fovFor(cam: Camera, width: number, height: number): number {
  const taller = Math.max(1, height / Math.max(1, width) / cam.ratio);
  return (
    (2 * Math.atan(Math.tan((cam.fov * Math.PI) / 360) * taller) * 180) /
    Math.PI
  );
}

const plateOf = (person: Standing): Omit<Plate, "x" | "y" | "z"> => ({
  k: person.id,
  id: person.id,
  name: person.name,
  line: person.line,
  st: person.st,
  tone: person.tone,
  photo: person.photo,
  w: 1.27,
  h: 1.64,
});

/** Side by side on their steps. Many on one step: those who need you stay
 *  large at the back, everybody else stands before them, small. */
export function onSteps(
  people: readonly Standing[],
  o: { x?: number; wide?: number } = {},
): Plate[] {
  const reach = o.wide ?? 4.1;
  const small = 0.46;
  return ([0, 1, 2] as const).flatMap((step) => {
    const row = people.filter((person) => person.step === step);
    const y = step * RISE + 0.02;
    const z = -step * DEEP;
    const crowd = row.length > 6;
    const large = crowd
      ? row.filter((person) => person.st === "need").slice(0, 3)
      : row;
    const rest = row.filter((person) => !large.includes(person)).slice(0, 33);
    // Four and more stand smaller, so that nobody hides a neighbour's name.
    const size = Math.min(1, reach / large.length / 1.33);
    const gap = Math.min(1.41, size * 1.33);
    const per = Math.min(
      11,
      Math.ceil(rest.length / Math.ceil(rest.length / 11)),
    );
    return [
      ...large.map((person, at) => ({
        ...plateOf(person),
        ...(size < 1 ? { s: size } : {}),
        x: (at - (large.length - 1) / 2) * gap + (o.x ?? 0.74),
        y,
        z: z + (rest.length ? 0.1 : 0.35),
      })),
      ...rest.map((person, at) => {
        const line = Math.floor(at / per);
        const here = Math.min(per, rest.length - line * per);
        return {
          ...plateOf(person),
          mini: true,
          line: "",
          w: small,
          h: small * 1.14,
          x: ((at % per) - (here - 1) / 2) * (small + 0.035),
          y,
          z: z + 1.3 + line * 0.72,
          r: 0.22,
          d: 0.07,
        };
      }),
    ];
  });
}

/** One person in front on their own step; another step shows who is there. */
export function inFront(
  person: Standing,
  others: readonly Standing[],
  o: Partial<Plate> & { side?: number; alone?: boolean } = {},
): Plate[] {
  const { side = -0.72, alone = false, ...own } = o;
  const seen = new Set<number>();
  const rest = alone
    ? []
    : others.filter((other) => {
        // The lowest step's picture ends before the top one.
        const near =
          other.id !== person.id &&
          other.step > 0 &&
          other.step !== person.step &&
          !(person.step === 0 && other.step === 2) &&
          !seen.has(other.step);
        if (near) seen.add(other.step);
        return near;
      });
  return [
    ...onSteps(
      rest.map((other) => ({ ...other, st: "off" as const })),
      { x: side },
    ),
    {
      ...plateOf(person),
      x: 1,
      y: person.step * RISE + 0.02,
      z: -person.step * DEEP + 0.85,
      s: 1.25,
      ...own,
    },
  ];
}

/** Small cards beside a person, one for each lead or call, up to what fits. */
export function cards(
  count: number,
  st: PlateState | ((at: number) => PlateState),
  o: { per?: number; x?: number; z?: number; k?: string } = {},
): Plate[] {
  const per = o.per ?? 7;
  return Array.from({ length: count }, (_, at) => {
    const line = Math.floor(at / per);
    const here = Math.min(per, count - line * per);
    return {
      k: `card-${o.k ?? ""}${at}`,
      st: typeof st === "function" ? st(at) : st,
      tone: "good",
      lead: true,
      w: 0.4,
      h: 0.54,
      r: 0.14,
      d: 0.05,
      x: (o.x ?? 0) + ((at % per) - (here - 1) / 2) * 0.47,
      y: 0.02,
      z: (o.z ?? 0.6) - line * 0.42,
    };
  });
}

const namesFor = (people: readonly Standing[]): Shot["names"] =>
  isMany(people)
    ? [
        "Sell",
        "Lead",
        people.filter((person) => person.step === 2).length > 1
          ? "Owners"
          : "Owner",
      ]
    : people.filter((person) => person.step === 2).length > 1
      ? ["Sell", "Lead|the team", "Owners"]
      : NAMES;
/** Close to one person only their own step says its name. */
const ownName = (step: StepNumber): Shot["names"] => [
  step === 0 ? NAMES[0] : "",
  step === 1 ? NAMES[1] : "",
  step === 2 ? NAMES[2] : "",
];
const litOnly = (step: StepNumber, how = 1): Shot["lit"] => [
  step >= 0 ? how : 0,
  step >= 1 ? how : 0,
  step >= 2 ? how : 0,
];
const NO_NAMES: Shot["names"] = ["", "", ""];

/** Everybody, on their steps. */
export function teamShot(people: readonly Standing[], wide: boolean): Shot {
  const many = isMany(people);
  if (people.length <= 1)
    return {
      plates: [
        ...onSteps(people),
        {
          k: "new",
          st: "empty",
          tone: "calls",
          x: 0.74,
          y: 0.02,
          z: 0.35,
          w: 1.27,
          h: 1.64,
        },
      ],
      cam: allSteps(wide),
      lit: [0.35, 0, 1],
      names: NAMES,
    };
  const on = (step: number) =>
    String(people.filter((person) => person.step === step).length);
  return {
    plates: onSteps(people),
    cam: many ? allSteps(wide, { y: 1.62, fov: 21.2 }) : allSteps(wide),
    front: many ? 1.9 : 0,
    lit: [1, 1, 1],
    counts: many ? [on(0), on(1), on(2)] : undefined,
    names: namesFor(people),
  };
}

const HEIGHT: Record<StepNumber, { y: number; fov: number }> = {
  0: { y: 1.42, fov: 14.4 },
  1: { y: 2.75, fov: 16 },
  2: { y: 3.2, fov: 16.4 },
};

/** One person. */
export function personShot(
  person: Standing,
  others: readonly Standing[],
  wide: boolean,
): Shot {
  return {
    plates: inFront(person, others),
    cam: oneStep(
      wide,
      wide ? { y: HEIGHT[person.step].y } : HEIGHT[person.step],
    ),
    lit: litOnly(person.step),
    names: ownName(person.step),
  };
}

/** The owners together on the top step. */
export function ownersShot(people: readonly Standing[], wide: boolean): Shot {
  const owners = people.filter((person) => person.step === 2);
  return {
    plates: onSteps(owners.slice(0, 3)),
    cam: oneStep(wide, wide ? { y: 3.2 } : HEIGHT[2]),
    lit: [0.5, 0.6, 1],
    names: owners.length > 1 ? ["", "", "Owners"] : ownName(2),
  };
}

/** The person stands on the step that is chosen for them. */
export function mayShot(
  person: Standing,
  step: StepNumber | null,
  others: readonly Standing[],
  wide: boolean,
): Shot {
  const at = step ?? person.step;
  const seen = new Set<number>();
  const rest = others.filter((other) => {
    if (other.id === person.id || other.step === 0 || seen.has(other.step))
      return false;
    seen.add(other.step);
    return true;
  });
  const quiet = rest.map((other) => ({ ...other, st: "off" as const }));
  const moved = {
    ...person,
    step: at,
    st: "ok" as const,
    line: "",
  };
  return {
    plates: onSteps([...quiet, moved]).map((plate) =>
      plate.id === person.id ? { ...plate, edge: true, s: 1.05 } : plate,
    ),
    cam: allSteps(wide),
    lit: litOnly(at),
    names: NAMES,
  };
}

/** Cards stand beside somebody: `count` of them, at most as many as fit. */
export function besideShot(
  person: Standing,
  count: number,
  st: PlateState,
  wide: boolean,
  o: { line?: string; quiet?: boolean } = {},
): Shot {
  const low = { ...person, step: 0 as const };
  return {
    plates: [
      ...inFront(low, [], {
        alone: true,
        x: count ? -1.05 : 0,
        z: 0.3,
        s: 1.15,
        ...(o.quiet ? { st: "off" as const } : {}),
        ...(o.line === undefined ? {} : { line: o.line }),
      }),
      ...cards(Math.min(count, 20), st, { per: 5, x: 1, z: 0.8 }),
    ],
    cam: oneStep(wide, { y: 1.2 }),
    lit: [0.8, 0, 0],
    names: NO_NAMES,
  };
}

/** Ten new leads before a seller, theirs lit. */
export function tenShot(person: Standing, theirs: number, wide: boolean): Shot {
  return {
    plates: [
      ...inFront({ ...person, step: 0, st: "ok", line: "" }, [], {
        alone: true,
        x: 0.15,
        z: -0.15,
        s: 1.2,
      }),
      ...cards(10, (at) => (at < theirs ? "ok" : "off"), {
        per: 10,
        z: 0.82,
      }),
    ],
    cam: oneStep(wide, { y: 1.2 }),
    lit: [1, 0, 0],
    names: NO_NAMES,
  };
}

/** Only the leads are left where somebody stood. */
export function cardsShot(count: number, wide: boolean): Shot {
  return {
    plates: cards(Math.min(count, 20), "ok", { per: 5, x: 0, z: 0.85 }),
    cam: oneStep(wide, { y: 0.7 }),
    lit: [1, 0, 0],
    names: NO_NAMES,
  };
}

/** New leads before each seller, in turn. */
export function turnsShot(people: readonly Standing[], wide: boolean): Shot {
  const sellers = people.filter((person) => person.step === 0).slice(0, 3);
  const places = sellers.map((_, at) => (at - (sellers.length - 1) / 2) * 1.41);
  return {
    plates: [
      ...onSteps(
        sellers.map((person) => ({ ...person, st: "ok" as const, line: "" })),
        { x: 0.1, wide: 4.6 },
      ).map((plate) => ({ ...plate, z: -0.1 })),
      ...places.flatMap((x, at) =>
        cards(2, "ok", { per: 2, x: x + 0.1, z: 0.82, k: `${at}-` }),
      ),
    ],
    cam: oneStep(wide, { y: 1.1 }),
    lit: [1, 0, 0],
    names: NO_NAMES,
  };
}

/** The top step waits for one more. */
export function gapShot(people: readonly Standing[], wide: boolean): Shot {
  const owners = people.filter((person) => person.step === 2).slice(0, 2);
  const free = topPlaces(owners.length);
  const rest = isMany(people) ? [] : people.filter((person) => person.step < 2);
  return {
    plates: [
      ...onSteps(rest.map((person) => ({ ...person, st: "off" as const }))),
      ...owners.map((person, at) => ({
        ...plateOf({ ...person, st: "ok" }),
        x: free[at],
        y: RISE * 2 + 0.02,
        z: -DEEP * 2 + 0.35,
      })),
      {
        k: "gap",
        st: "empty" as const,
        tone: "calls" as const,
        x: free[owners.length],
        y: RISE * 2 + 0.02,
        z: -DEEP * 2 + 0.35,
        w: 1.27,
        h: 1.64,
      },
    ],
    cam: allSteps(wide),
    lit: [0, 0, 1],
    names: owners.length > 1 ? ["Sells", "Leads|the team", "Owners"] : NAMES,
  };
}

/** Places on the top step, the last one for the newest owner. */
const topPlaces = (owners: number): number[] =>
  owners > 1 ? [-0.5, 0.86, 2.22] : [0.04, 1.46];

/**
 * Somebody rises to the top step as the company's name is typed. `part`: how
 * much of the name is there, 0 to 1; `done`: they stand there.
 */
export function riseShot(
  people: readonly Standing[],
  person: Standing,
  part: number,
  done: boolean,
  wide: boolean,
): Shot {
  const owners = people
    .filter((other) => other.step === 2 && other.id !== person.id)
    .slice(0, 2);
  const places = topPlaces(owners.length);
  const from = Math.min(person.step, 1);
  const climb = done ? 2 : from + (2 - from) * 0.92 * part;
  const quiet = isMany(people)
    ? []
    : people
        .filter((other) => other.step === 0 && other.id !== person.id)
        .slice(0, 3)
        .map((other) => ({ ...other, st: "off" as const }));
  return {
    plates: [
      ...onSteps(quiet),
      ...owners.map((other, at) => ({
        ...plateOf({ ...other, st: "ok" }),
        x: places[at],
        y: RISE * 2 + 0.02,
        z: -DEEP * 2 + 0.35,
      })),
      {
        ...plateOf({ ...person, st: "ok", line: done ? "Owner" : "" }),
        x: places[owners.length],
        y: RISE * climb + 0.02,
        z: -DEEP * climb + 0.35,
        edge: true,
      },
    ],
    cam: allSteps(wide),
    lit: done ? [0.4, 0.5, 1] : [0.4, 0.6, 1],
    names: done ? ["Sell", "Lead|the team", "Owners"] : NAMES,
  };
}

/** You go down one step as you type; the other owner stays on top. */
export function downShot(
  you: Standing,
  other: Standing | null,
  part: number,
  wide: boolean,
): Shot {
  const at = 2 - 0.92 * part;
  return {
    plates: [
      ...(other
        ? [
            {
              ...plateOf({ ...other, st: "ok" as const, line: "Owner" }),
              x: 1.46,
              y: RISE * 2 + 0.02,
              z: -DEEP * 2 + 0.35,
            },
          ]
        : []),
      {
        ...plateOf({ ...you, st: "ok", line: "You" }),
        x: 0.04,
        y: RISE * at + 0.02,
        z: -DEEP * at + 0.35,
        edge: true,
      },
    ],
    cam: allSteps(wide),
    lit: [0.7, 1, 0.6],
    names: NAMES,
  };
}

/** Somebody new: empty glass on the step they will stand on. */
export function newShot(
  name: string,
  step: StepNumber,
  others: readonly Standing[],
  wide: boolean,
  o: { sure?: boolean; close?: boolean; line?: string } = {},
): Shot {
  const newcomer: Standing = {
    id: "new",
    name,
    step,
    st: o.sure ? "ok" : "empty",
    tone: "calls",
    line: o.line ?? "",
  };
  if (o.close) {
    const shot = personShot(newcomer, others, wide);
    return shot;
  }
  const seen = new Set<number>();
  const quiet = others
    .filter((other) => {
      if (other.step === 0 || seen.has(other.step)) return false;
      seen.add(other.step);
      return true;
    })
    .map((other) => ({ ...other, st: "off" as const }));
  return {
    plates: onSteps([...quiet, newcomer]).map((plate) =>
      plate.id === "new"
        ? {
            ...plate,
            id: undefined,
            edge: o.sure,
            ...(step === 0 ? { z: 0.7, s: 1.2 } : {}),
          }
        : plate,
    ),
    cam: allSteps(wide),
    lit: litOnly(step),
    names: NAMES,
  };
}

/* ---------- The flat picture ---------- */

export type Spot = Readonly<{ x: number; y: number; scale: number }>;

/** Where a place in the scene is on the picture, in pixels. `scale`: pixels a
 *  unit is there. */
export function projector(cam: Camera, width: number, height: number) {
  const less = (a: Point, b: Point): Point => [
    a[0] - b[0],
    a[1] - b[1],
    a[2] - b[2],
  ];
  const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: Point, b: Point): Point => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const unit = (a: Point): Point => {
    const long = Math.hypot(...a) || 1;
    return [a[0] / long, a[1] / long, a[2] / long];
  };
  const ahead = unit(less(cam.to, cam.at));
  const right = unit(cross(ahead, [0, 1, 0]));
  const up = cross(right, ahead);
  const focal =
    height / 2 / Math.tan((fovFor(cam, width, height) * Math.PI) / 360);
  return (x: number, y: number, z: number): Spot => {
    const from = less([x, y, z], cam.at);
    const scale = focal / Math.max(0.1, dot(from, ahead));
    return {
      x: width / 2 + dot(from, right) * scale,
      y: height / 2 - dot(from, up) * scale,
      scale,
    };
  };
}
