/**
 * The moves of the model world: which parts stand at each stage, and how one
 * stage becomes the next. Plain sums, no clock of its own: the scene asks
 * `at(now)` while `moving(now)` is true and then draws no more.
 */
import { STAGES, type Stage } from "./trades";

export const PARTS = [
  "outline",
  "object",
  "plate",
  "path",
  "flag",
  "extras",
] as const;
export type Part = (typeof PARTS)[number];
/** 0 is not there, 1 stands. */
export type Standing = Readonly<Record<Part, number>>;

/** What stands at a stage. Without a price there is no plate, ever. */
export function standingAt(stage: Stage, hasPrice: boolean): Standing {
  const step = STAGES.indexOf(stage);
  return {
    outline: step === 0 ? 1 : 0,
    object: step >= 1 ? 1 : 0,
    plate: step >= 2 && hasPrice ? 1 : 0,
    path: step >= 3 ? 1 : 0,
    flag: step >= 3 ? 1 : 0,
    extras: step >= 4 ? 1 : 0,
  };
}

/** Milliseconds from the start of the move: when a part begins and how long
    it takes to come. Everything is still again after 520. */
const COMES: Readonly<Record<Part, readonly [from: number, takes: number]>> = {
  outline: [0, 300],
  object: [100, 420],
  plate: [0, 420],
  path: [0, 440],
  flag: [200, 320],
  extras: [0, 480],
};
/** Leaving is quicker than coming. */
const LEAVES_MS = 300;
export const LONGEST_MS = 520;

/** `cubic-bezier(0.22, 1, 0.36, 1)`, near enough: quick, then settles. */
export const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 4;

export class Moves {
  private from: Standing;
  private to: Standing;
  private since = -Infinity;

  constructor(standing: Standing) {
    this.from = standing;
    this.to = standing;
  }

  /** Go to this standing. Starts from where the parts are right now. */
  go(to: Standing, now: number, atOnce = false): boolean {
    if (PARTS.every((part) => this.to[part] === to[part])) return false;
    this.from = atOnce ? to : this.at(now);
    this.to = to;
    this.since = atOnce ? -Infinity : now;
    return true;
  }

  moving(now: number): boolean {
    return now - this.since < LONGEST_MS;
  }

  at(now: number): Standing {
    const gone = now - this.since;
    const standing = {} as Record<Part, number>;
    for (const part of PARTS) {
      const from = this.from[part];
      const to = this.to[part];
      const [begins, takes] = to > from ? COMES[part] : [0, LEAVES_MS];
      standing[part] = from + (to - from) * ease((gone - begins) / takes);
    }
    return standing;
  }
}
