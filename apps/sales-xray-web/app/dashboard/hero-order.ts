/**
 * In what order the pictures on top of Home and everything under them stand.
 *
 * Smart: the company's own numbers say it (hero-rule.ts). It is chosen once for
 * the morning and once for the afternoon and kept on this device, so Home is
 * not another page each time it is opened; earlier only when the company passes
 * a point (its first lead, call or sale, the month's last days) or the morning's
 * late follow-ups are half done. A pin keeps one picture first.
 *
 * My order: as the person arranged it, on this device, for this person in this
 * company (hero-arrange.tsx). It wins over the rule: a picture of theirs shows
 * as long as it has one true thing to say.
 */
import {
  manyLate,
  MOST,
  NOON,
  worthOf,
  type Choice,
  type Facts,
} from "./hero-rule";
import type { HeroKey } from "./hero-types";

export const PICTURES: readonly HeroKey[] = [
  "month",
  "closest",
  "late",
  "week",
  "fresh",
  "path",
];

export type PanelKey = "todo" | "team" | "ask" | "mine";
export const PANELS: readonly PanelKey[] = ["todo", "team", "ask", "mine"];

export type Arrangement = {
  /** "smart": the rule above says which is first. */
  mode: "smart" | "mine";
  pictures: readonly HeroKey[];
  panels: readonly PanelKey[];
  hidden: readonly (HeroKey | PanelKey)[];
  /** Smart keeps this one first. */
  pin: HeroKey | null;
};

export const AS_IT_WAS: Arrangement = {
  mode: "smart",
  pictures: PICTURES,
  panels: PANELS,
  hidden: [],
  pin: null,
};

const INDIA = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
});

/** The day, its number, how many its month has, and the hour, in India. */
export function indiaClock(now: number) {
  const part = Object.fromEntries(
    INDIA.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  const [year, month, day] = [part.year, part.month, part.day].map(Number);
  return {
    key: `${part.year}-${part.month}-${part.day}`,
    month: `${part.year}-${part.month}`,
    day,
    days: new Date(Date.UTC(year, month, 0)).getUTCDate(),
    hour: Number(part.hour),
  };
}

type Chosen = { first: HeroKey; at: number; point?: string };

/** Morning or afternoon, of which day. */
export const halfOf = (at: number) => {
  const { key, hour } = indiaClock(at);
  return `${key}:${hour < NOON ? "am" : "pm"}`;
};

/** What was chosen lately, while it still stands. `can`: the pictures that can
 *  be drawn and are not hidden. Also one that would now be past the last. */
export function stillFirst(
  chosen: Chosen | null,
  choice: Choice,
  facts: Facts,
  can: readonly HeroKey[],
  now: number,
): HeroKey | null {
  if (!chosen || !can.includes(chosen.first)) return null;
  if (!worthOf(facts).has(chosen.first)) return null;
  if (now < chosen.at || halfOf(chosen.at) !== halfOf(now)) return null;
  if (chosen.point !== choice.point) return null;
  // The list was the first job; half done, it is not any more.
  if (chosen.first === "late" && facts.late * 2 < manyLate(facts.sellers))
    return null;
  return chosen.first;
}

/** The deck, front first. `can`: the pictures that can be drawn at all. */
export function deckOf(
  arrangement: Arrangement,
  can: readonly HeroKey[],
  smart: readonly HeroKey[],
): HeroKey[] {
  const shown = (key: HeroKey) =>
    can.includes(key) && !arrangement.hidden.includes(key);
  if (arrangement.mode === "mine") return arrangement.pictures.filter(shown);
  const { pin } = arrangement;
  const rest = smart.filter((key) => key !== pin && shown(key));
  return pin && shown(pin) ? [pin, ...rest].slice(0, MOST) : rest;
}

/** Team today always stands: everything else of the team's Home is behind it. */
export const panelsOf = (arrangement: Arrangement): PanelKey[] =>
  arrangement.panels.filter(
    (key) => key === "team" || !arrangement.hidden.includes(key),
  );

/** One place up or down. The same list when it can't go further. */
export function moved<T>(list: readonly T[], item: T, by: -1 | 1): T[] {
  const next = [...list];
  const from = next.indexOf(item);
  const to = from + by;
  if (from < 0 || to < 0 || to >= next.length) return next;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Everything known once, in the kept order; what is new comes last. */
function whole<T extends string>(kept: unknown, all: readonly T[]): T[] {
  const list = Array.isArray(kept)
    ? [...new Set(kept)].filter((key): key is T => all.includes(key as T))
    : [];
  return [...list, ...all.filter((key) => !list.includes(key))];
}

export function readArrangement(raw: string | null): Arrangement {
  if (!raw) return AS_IT_WAS;
  try {
    const kept = JSON.parse(raw) as Partial<Arrangement> | null;
    if (!kept || typeof kept !== "object") return AS_IT_WAS;
    const mine = kept.mode === "mine";
    const hidden: unknown[] = Array.isArray(kept.hidden)
      ? [...kept.hidden]
      : [];
    // A picture made later never enters an order of one's own by itself.
    if (mine && Array.isArray(kept.pictures))
      hidden.push(...PICTURES.filter((key) => !kept.pictures?.includes(key)));
    return {
      mode: mine ? "mine" : "smart",
      pictures: whole(kept.pictures, PICTURES),
      panels: whole(kept.panels, PANELS),
      hidden: [...PICTURES, ...PANELS].filter((key) => hidden.includes(key)),
      pin: PICTURES.find((key) => key === kept.pin) ?? null,
    };
  } catch {
    return AS_IT_WAS;
  }
}

/* ---------- On this device ---------- */

const ORDER = "sx:home-order";
const FIRST = "sx:home-first";
/** Said on the window when Home is arranged anew. */
export const ARRANGED = "sx:home-arranged";

/** Whose Home: one person in one company. */
export type Whose = { personId: string; tenantId: string } | null | undefined;
const named = (name: string, who: Whose) =>
  `${name}:${who?.personId ?? "-"}:${who?.tenantId ?? "-"}`;

function get(name: string): string | null {
  try {
    return window.localStorage.getItem(name);
  } catch {
    return null;
  }
}

/** Kept only while it can't be written to the device. */
const here = new Map<string, string | null>();

function put(name: string, value: string | null) {
  here.delete(name);
  try {
    if (value === null) window.localStorage.removeItem(name);
    else window.localStorage.setItem(name, value);
  } catch {
    here.set(name, value);
  }
}

/** As text, so it is the same value until it changes. */
export function keptArrangement(who: Whose): string | null {
  const name = named(ORDER, who);
  return here.get(name) ?? get(name);
}

/** Null: back to how it was. */
export function keepArrangement(who: Whose, next: Arrangement | null) {
  put(named(ORDER, who), next && JSON.stringify(next));
  // The choice made before it is no longer asked for.
  put(named(FIRST, who), null);
  window.dispatchEvent(new Event(ARRANGED));
}

export function keptFirst(who: Whose): Chosen | null {
  try {
    const kept = JSON.parse(get(named(FIRST, who)) ?? "null") as Chosen | null;
    return kept && PICTURES.includes(kept.first) && Number.isFinite(kept.at)
      ? kept
      : null;
  } catch {
    return null;
  }
}

export function keepFirst(
  who: Whose,
  first: HeroKey,
  at: number,
  point: string,
) {
  put(named(FIRST, who), JSON.stringify({ first, at, point }));
}
