/**
 * Which picture Home opens on, and in what order everything under it stands.
 *
 * Smart, the first match wins:
 *  1. the last 7 days of the month: the month;
 *  2. before noon with many follow-ups late: call these first;
 *  3. from noon on with people close to buying: the closest people;
 *  4. else the month.
 * The others follow in the order month, closest, late. A picture with nothing
 * to say is not in the deck. What was chosen stays for some hours, so Home is
 * not another page each time it is opened.
 *
 * My order: as the person arranged it, on this device, for this person in this
 * company (hero-arrange.tsx).
 */
import type { HeroData, HeroKey } from "./hero-types";

export const PICTURES: readonly HeroKey[] = ["month", "closest", "late"];

export type PanelKey = "todo" | "team" | "ask" | "mine";
export const PANELS: readonly PanelKey[] = ["todo", "team", "ask", "mine"];

export type Arrangement = {
  /** "smart": the rule above says which is first. */
  mode: "smart" | "mine";
  pictures: readonly HeroKey[];
  panels: readonly PanelKey[];
  hidden: readonly (HeroKey | PanelKey)[];
};

export const AS_IT_WAS: Arrangement = {
  mode: "smart",
  pictures: PICTURES,
  panels: PANELS,
  hidden: [],
};

/** So many late follow-ups are the day's first job. */
export const MANY_LATE = 10;
export const LAST_DAYS = 7;
const NOON = 12;
/** What Smart chose stays this long, on the same day in India. */
export const STEADY_MS = 4 * 60 * 60 * 1000;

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

/** The picture Smart opens on, of those that have something to say. */
export function smartFirst(
  data: Pick<HeroData, "late">,
  there: readonly HeroKey[],
  now: number,
): HeroKey | null {
  const { day, days, hour } = indiaClock(now);
  const has = (key: HeroKey) => there.includes(key);
  if (days - day < LAST_DAYS && has("month")) return "month";
  if (hour < NOON && has("late") && (data.late?.count ?? 0) >= MANY_LATE)
    return "late";
  if (hour >= NOON && has("closest")) return "closest";
  return PICTURES.find(has) ?? null;
}

type Chosen = { first: HeroKey; at: number };

/** What was chosen lately and still stands. */
export function stillFirst(
  chosen: Chosen | null,
  there: readonly HeroKey[],
  now: number,
): HeroKey | null {
  if (!chosen || !there.includes(chosen.first)) return null;
  const age = now - chosen.at;
  return age >= 0 &&
    age < STEADY_MS &&
    indiaClock(chosen.at).key === indiaClock(now).key
    ? chosen.first
    : null;
}

/** The deck, front first. */
export function deckOf(
  arrangement: Arrangement,
  there: readonly HeroKey[],
  first: HeroKey | null,
): HeroKey[] {
  const shown = there.filter((key) => !arrangement.hidden.includes(key));
  const by = (order: readonly HeroKey[]) =>
    order.filter((key) => shown.includes(key));
  if (arrangement.mode === "mine") return by(arrangement.pictures);
  const rest = by(PICTURES);
  return first && rest.includes(first)
    ? [first, ...rest.filter((key) => key !== first)]
    : rest;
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
    const hidden = Array.isArray(kept.hidden) ? kept.hidden : [];
    return {
      mode: kept.mode === "mine" ? "mine" : "smart",
      pictures: whole(kept.pictures, PICTURES),
      panels: whole(kept.panels, PANELS),
      hidden: [...PICTURES, ...PANELS].filter((key) => hidden.includes(key)),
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

export function keepFirst(who: Whose, first: HeroKey, at: number) {
  put(named(FIRST, who), JSON.stringify({ first, at }));
}
