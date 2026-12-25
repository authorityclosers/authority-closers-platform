/**
 * When the model world stands still. A slow phone, a saved-data connection or
 * reduced motion never loads the live scene; a phone that turns out too slow
 * goes back to the still by itself and is not asked again in this visit.
 */

export type Phone = Readonly<{
  reducedMotion: boolean;
  saveData: boolean;
  /** "slow-2g", "2g", "3g", "4g", or nothing where the browser won't say. */
  connection?: string;
  /** Gigabytes, as the browser rounds them. */
  memory?: number;
  cores?: number;
  webgl: boolean;
  /** This visit already found the phone too slow. */
  foundSlow: boolean;
}>;

export type StillReason =
  | "reduced-motion"
  | "save-data"
  | "slow-connection"
  | "small-phone"
  | "no-webgl"
  | "found-slow";

/** Why this phone shows the still from the start, or null for the live
    scene. */
export function stillReason(phone: Phone): StillReason | null {
  if (phone.reducedMotion) return "reduced-motion";
  if (phone.saveData) return "save-data";
  if (phone.foundSlow) return "found-slow";
  if (phone.connection && phone.connection !== "4g") return "slow-connection";
  if ((phone.memory ?? 8) <= 2 || (phone.cores ?? 8) <= 3) return "small-phone";
  return phone.webgl ? null : "no-webgl";
}

const SLOW_KEY = "sx-model-still";

export function rememberSlow(): void {
  try {
    sessionStorage.setItem(SLOW_KEY, "1");
  } catch {
    // Private windows may refuse: the phone is measured again.
  }
}

/** Reads the phone the page runs on. */
export function readPhone(): Phone {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  let foundSlow = false;
  try {
    foundSlow = sessionStorage.getItem(SLOW_KEY) === "1";
  } catch {
    // As above.
  }
  return {
    reducedMotion:
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false,
    saveData: nav.connection?.saveData === true,
    connection: nav.connection?.effectiveType,
    memory: nav.deviceMemory,
    cores: nav.hardwareConcurrency,
    webgl: typeof WebGL2RenderingContext !== "undefined",
    foundSlow,
  };
}

/** A frame longer than this is seen as a stutter. */
export const SLOW_FRAME_MS = 33.4;
/** Two in a row this long: no need to wait for more. */
const FROZEN_FRAME_MS = 250;
/** Moves last half a second, so the count runs on over several of them. */
const ENOUGH_MS = 700;
const KEPT_MS = 2_000;
/** Longer than this the page was asleep, not slow. */
const ASLEEP_MS = 1_500;
/** Building the scene and its first picture may take this long. */
export const FIRST_DRAW_MS = 1_200;

/**
 * Watches the frames of the moves. The scene draws only while something
 * moves, so each move says `begin()` and then `frame()` for every picture.
 * `frame` answers true once the phone is too slow: a quarter of the frames of
 * the last two seconds of movement were late.
 */
export class FrameWatch {
  private frames: number[] = [];
  private last: number | null = null;
  private frozen = 0;

  /** A move begins. The gap before it is rest, not a slow frame. */
  begin(): void {
    this.last = null;
  }

  frame(now: number): boolean {
    const last = this.last;
    this.last = now;
    if (last === null) return false;
    const took = now - last;
    if (took <= 0 || took > ASLEEP_MS) return false;
    this.frozen = took >= FROZEN_FRAME_MS ? this.frozen + 1 : 0;
    if (this.frozen >= 2) return true;
    this.frames.push(took);
    let total = this.frames.reduce((sum, ms) => sum + ms, 0);
    while (total > KEPT_MS && this.frames.length > 1)
      total -= this.frames.shift()!;
    if (total < ENOUGH_MS) return false;
    const late = this.frames.filter((ms) => ms > SLOW_FRAME_MS).length;
    return late / this.frames.length >= 0.25;
  }
}
