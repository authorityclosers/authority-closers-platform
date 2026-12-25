/**
 * What this phone was already told about new versions: once per version and
 * phone, a small pop-up says "Sales XRay is updated" (owner, 24 Dec 2026: "the
 * pop-up came every time before, and the app felt cared for").
 *
 * Kept on the phone only. A version with nothing to tell is taken without a
 * word, and what it brought is told with the next one. Versions that follow
 * each other closely are told together.
 */
import { namesAndroid } from "../in-app";
import type { UpdateNote } from "../shell/updates-client";
import { NEWS, type NewsEntry } from "./news";

const KEY = "sx.updates";
const TAKEN_KEY = "sx.updates.taken";
const TAKEN_AGAIN_MS = 6 * 3_600_000;
const PLACE_KEY = "sx.updates.place";
/** The bell has shown a banner here: this phone had the app before. */
const OLDER_PHONE_KEY = "sx-activity-popped";
/** The first time, how far back the news goes. */
const FIRST_NEWS_MS = 3 * 86_400_000;
/** The screen an update closed is opened again within this time. */
export const PLACE_KEPT_MS = 2 * 3_600_000;
export const MOST_LINES = 3;
/** Two versions within this time are one pop-up: the second waits. */
export const TELL_AGAIN_MS = 2 * 3_600_000;

type Memory = {
  /** The version of the pages this phone was last told about; "" while no
   *  version was seen yet. */
  release: string;
  /** News up to here was told. */
  newsAt: number;
  /** The newest entry of news.ts that was told. */
  news: string | null;
  /** When the last pop-up of a new version was shown. */
  toldAt: number;
  /** Waiting versions and store versions already offered. */
  offered: string[];
  /** The version that waits, and since when. */
  waiting?: { id: string; since: number };
};

function read(): Memory | null {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null") as Memory;
    return kept &&
      typeof kept.release === "string" &&
      typeof kept.newsAt === "number"
      ? {
          ...kept,
          news: typeof kept.news === "string" ? kept.news : null,
          toldAt: typeof kept.toldAt === "number" ? kept.toldAt : 0,
          offered: Array.isArray(kept.offered)
            ? kept.offered.filter((id) => typeof id === "string")
            : [],
        }
      : null;
  } catch {
    return null;
  }
}

function write(next: Memory) {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: told again next time at worst.
  }
}

function olderPhone(): boolean {
  try {
    return localStorage.getItem(OLDER_PHONE_KEY) !== null;
  } catch {
    return false;
  }
}

/** What this phone knows, or a fresh start: an offer is remembered also before
 *  the first version was. */
const readOrStart = (now: number): Memory =>
  read() ?? { release: "", newsAt: now, news: null, toldAt: 0, offered: [] };

/** Since when, and since which entry, this phone's news is untold. */
export type Since = Readonly<{ at: number; news: string | null }>;

/**
 * Whether these pages are new to this phone, and since when its news is
 * untold. A phone seen for the first time is only remembered.
 */
export function arrivedSince(own: string | null, now: number): Since | null {
  if (!own) return null;
  const kept = read();
  if (kept?.release)
    return kept.release === own ? null : { at: kept.newsAt, news: kept.news };
  if (olderPhone()) return { at: now - FIRST_NEWS_MS, news: null };
  write({
    ...readOrStart(now),
    release: own,
    newsAt: now,
    news: NEWS[0]?.id ?? null,
  });
  return null;
}

/** A pop-up told a new version a short while ago. */
export function toldLately(now: number): boolean {
  const at = read()?.toldAt ?? 0;
  return now >= at && now - at < TELL_AGAIN_MS;
}

/** The new pages are known here; `told` when the pop-up said so. */
export function keepArrival(own: string, told: boolean, now: number) {
  const kept = read();
  write({
    ...readOrStart(now),
    release: own,
    ...(told
      ? { newsAt: now, news: NEWS[0]?.id ?? null, toldAt: now }
      : { newsAt: kept?.release ? kept.newsAt : now - FIRST_NEWS_MS }),
  });
}

/** Whether a piece of news still has to be told by the bell's own banner.
 *  `own` is undefined while the app hasn't said which pages it draws. */
export function newsUntold(
  note: UpdateNote,
  own: string | null | undefined,
): boolean {
  if (own === undefined) return false;
  // Pages without a release have no pop-up of their own.
  if (own === null) return true;
  const kept = read();
  // The new version's own pop-up tells it.
  if (kept?.release ? kept.release !== own : olderPhone()) return false;
  const at = Date.parse(note.published_at ?? "");
  return !kept || Number.isNaN(at) || at > kept.newsAt;
}

/** The entries of news.ts this phone wasn't told. */
function untold(
  entries: readonly NewsEntry[],
  since: Since,
  all: readonly NewsEntry[],
) {
  const last = since.news
    ? all.findIndex((entry) => entry.id === since.news)
    : -1;
  if (last >= 0) {
    const fresh = new Set(all.slice(0, last).map((entry) => entry.id));
    return entries.filter((entry) => fresh.has(entry.id));
  }
  // Told by a newer copy than this one, or never told: by the day.
  return entries.filter(
    (entry) =>
      Date.parse(
        `${entry.date}T${since.news ? "00:00:00" : "23:59:59"}+05:30`,
      ) > since.at,
  );
}

/** The news of every version since then, for this person's role, in at most
 *  three short lines: what these pages bring first, then what the server says. */
export function newsLines(
  entries: readonly NewsEntry[],
  notes: readonly UpdateNote[],
  since: Since,
  iPhone: boolean,
  all: readonly NewsEntry[] = NEWS,
): string[] {
  const said = notes
    .filter((note) => {
      const at = Date.parse(note.published_at ?? "");
      return !note.draft && at > since.at;
    })
    .sort(
      (a, b) =>
        Number(b.major) - Number(a.major) ||
        Date.parse(b.published_at ?? "") - Date.parse(a.published_at ?? ""),
    );
  const lines = [...untold(entries, since, all), ...said]
    .map((entry) => entry.title.trim())
    .filter((line) => line && !(iPhone && namesAndroid(line)));
  return [...new Set(lines)].slice(0, MOST_LINES);
}

/** When this version began to wait here. */
export function waitingSince(id: string, now: number): number {
  const kept = read();
  if (kept?.waiting?.id === id) return kept.waiting.since;
  write({ ...readOrStart(now), waiting: { id, since: now } });
  return now;
}

/** This version could not be taken on the way back in: it offers itself now. */
export function offerSoon(id: string) {
  write({ ...readOrStart(Date.now()), waiting: { id, since: 0 } });
}

export const wasOffered = (id: string) => read()?.offered.includes(id) ?? false;

export function keepOffered(id: string) {
  const kept = readOrStart(Date.now());
  if (!kept.offered.includes(id))
    write({ ...kept, offered: [...kept.offered, id].slice(-20) });
}

/** The app takes one version by itself once, then leaves it to the person: a
 *  server that names a version it doesn't serve yet never starts a loop. */
export function mayTake(id: string, now: number): boolean {
  try {
    const last = JSON.parse(localStorage.getItem(TAKEN_KEY) ?? "null") as {
      id?: unknown;
      at?: unknown;
    } | null;
    return !(
      last?.id === id &&
      typeof last.at === "number" &&
      now - last.at < TAKEN_AGAIN_MS
    );
  } catch {
    return false;
  }
}

/** False where the phone keeps nothing: then the person takes it. */
export function keepTaken(id: string, now: number): boolean {
  try {
    localStorage.setItem(TAKEN_KEY, JSON.stringify({ id, at: now }));
    return true;
  } catch {
    return false;
  }
}

/** The screen the update closes, so the next opening shows it again. */
export function keepPlace(path: string, now: number) {
  try {
    localStorage.setItem(PLACE_KEY, JSON.stringify({ path, at: now }));
  } catch {
    // The app opens on Home then.
  }
}

/** That screen, once; null when it was long ago or is no screen of the app. */
export function takePlace(now: number): string | null {
  try {
    const raw = localStorage.getItem(PLACE_KEY);
    if (raw === null) return null;
    localStorage.removeItem(PLACE_KEY);
    const kept = JSON.parse(raw) as { path?: unknown; at?: unknown };
    return typeof kept.path === "string" &&
      /^\/(?![/\\])/.test(kept.path) &&
      typeof kept.at === "number" &&
      now - kept.at >= 0 &&
      now - kept.at <= PLACE_KEPT_MS
      ? kept.path
      : null;
  } catch {
    return null;
  }
}
