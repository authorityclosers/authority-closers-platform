/** Last first pages and desks, kept on this device, so the phone app's next
 * launch shows them at once while they sync (owner bug #67, 29 Oct 2026:
 * "cache and previous things can be preloaded"). A confirmed person + session
 * + workspace is required, and every filter is part of the key. One identity,
 * a day, six answers, this build's own; forgotten with everything else kept
 * here (shell/forget-device.ts). The device gets them without whole phone
 * numbers (kept-safe.ts); this visit keeps them as they came. Storage being
 * unavailable must never stop a network read. */
import {
  deskWithMoves,
  inStageList,
  inWorkView,
  onLeadMoved,
} from "./lead-moves";
import type { Desk, LeadPage, LeadRow, ListMore } from "./leads-client";
import { readLeads } from "./leads-client";
import { forDevice, noLongerTheirs } from "../shell/kept-safe";
import { RELEASE } from "../shell/release";
import { LEADS_CACHE_SLOT as SLOT, leadDataRound } from "./list-cache-slot";
import { pulseMovedAt } from "./pulse";

const MAX_AGE = 24 * 60 * 60_000;
const MAX_ENTRIES = 6;
type Entry = { at: number; value: unknown };
type Store = {
  identity: string;
  release: string;
  entries: Record<string, Entry>;
  /** The list the person opened last, as it was asked for: never one that was
   *  only read ahead. */
  opened?: string;
};
const valid = (identity: string | null | undefined): identity is string => {
  if (!identity) return false;
  try {
    const parts: unknown = JSON.parse(identity);
    return (
      Array.isArray(parts) &&
      // Person, session, company and, once known, their role in it.
      (parts.length === 3 || parts.length === 4) &&
      parts.every((part) => typeof part === "string" && !!part)
    );
  } catch {
    return false;
  }
};
const isEntry = (entry: unknown): entry is Entry =>
  !!entry &&
  typeof entry === "object" &&
  typeof (entry as Entry).at === "number" &&
  "value" in entry;

/** This visit's own copy, whole. It is let go with the device's (its round). */
let visit: { round: number; store: Store } | null = null;

function onDevice(): Store | null {
  try {
    const stored = JSON.parse(
      localStorage.getItem(SLOT) ?? "null",
    ) as Store | null;
    if (
      stored?.release !== RELEASE ||
      typeof stored.identity !== "string" ||
      !stored.entries ||
      typeof stored.entries !== "object"
    )
      return null;
    return {
      ...stored,
      entries: Object.fromEntries(
        Object.entries(stored.entries).filter(([, entry]) => isEntry(entry)),
      ),
    };
  } catch {
    /* Private browsers may refuse site data. */
    return null;
  }
}

function read(identity: string): Store {
  const stored = onDevice();
  const device =
    stored?.identity === identity
      ? stored
      : { identity, release: RELEASE, entries: {} };
  if (
    !visit ||
    visit.round !== leadDataRound() ||
    visit.store.identity !== identity
  )
    return device;
  // As old as the device's own: a tab beside this one may have a newer one.
  const entries = { ...device.entries };
  for (const [key, entry] of Object.entries(visit.store.entries))
    if (!entries[key] || entries[key].at <= entry.at) entries[key] = entry;
  return { ...device, entries, opened: device.opened ?? visit.store.opened };
}

function write(store: Store) {
  visit = { round: leadDataRound(), store };
  try {
    localStorage.setItem(
      SLOT,
      JSON.stringify({ ...store, entries: forDevice(store.entries) }),
    );
  } catch {
    /* The list still works without storage. */
  }
}

export function cachedLeadData<T>(
  identity: string | null | undefined,
  key: string,
): T | null {
  if (!valid(identity) || typeof window === "undefined") return null;
  const entry = read(identity).entries[key];
  return entry && Date.now() - entry.at >= 0 && Date.now() - entry.at < MAX_AGE
    ? (entry.value as T)
    : null;
}

/** How long ago this answer was read here, or null when nothing is kept. */
export function leadDataAge(
  identity: string | null | undefined,
  key: string,
): number | null {
  if (!valid(identity) || typeof window === "undefined") return null;
  const entry = read(identity).entries[key];
  return entry ? Math.max(0, Date.now() - entry.at) : null;
}

export function rememberLeadData(
  identity: string | null | undefined,
  key: string,
  value: unknown,
) {
  if (!valid(identity) || typeof window === "undefined") return;
  const store = read(identity);
  const entries = Object.entries(store.entries).filter(
    ([name, entry]) => name !== key && Date.now() - entry.at < MAX_AGE,
  );
  // The oldest goes first, but not the list the person opened last.
  while (entries.length > MAX_ENTRIES - 1) {
    const oldest = entries.findIndex(
      ([name]) => name !== `list:${store.opened}`,
    );
    entries.splice(Math.max(0, oldest), 1);
  }
  store.entries = Object.fromEntries([
    ...entries,
    [key, { at: Date.now(), value }],
  ]);
  write(store);
}

/** The server says this list is not theirs to see (any more). */
export function dropLeadData(identity: string | null | undefined, key: string) {
  if (!valid(identity) || typeof window === "undefined") return;
  const store = read(identity);
  if (!(key in store.entries)) return;
  store.entries = Object.fromEntries(
    Object.entries(store.entries).filter(([name]) => name !== key),
  );
  write(store);
}

export type ListAsk = Parameters<typeof readLeads>[0];
/** The filters that are on, in one order: the same list has one place here
 *  however it was asked for. */
const plainMore = (more: ListAsk["more"]) =>
  more
    ? Object.fromEntries(
        Object.entries(more)
          .filter(([, value]) => value !== null && value !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : null;
export const listQuestion = (ask: ListAsk) =>
  JSON.stringify([
    ask.scope,
    ask.owner ?? null,
    ask.stage ?? null,
    ask.search?.trim() ?? "",
    ask.test ?? false,
    ask.pipeline ?? null,
    plainMore(ask.more),
  ]);
export const cachedLeadPage = (
  identity: string | null | undefined,
  ask: ListAsk,
) => cachedLeadData<LeadPage>(identity, `list:${listQuestion(ask)}`);
type Read = { at: number; request: Promise<LeadPage> };
const pending = new Map<string, Read>();
const warming = new Map<string, Read>();
/** Begun before the last word that something changed (pulse.ts): it may be
 *  older than that change, so it is asked again. */
const outdated = (read: Read) => read.at < pulseMovedAt();
/** Warm-up and mounted list share their first read. Callers ignore aborted results;
 * the read itself can finish for the other reader. Never share across identities. */
export function readFirstLeads(
  identity: string | null | undefined,
  ask: ListAsk,
  signal?: AbortSignal,
): Promise<LeadPage> {
  if (!valid(identity)) return readLeads(ask, signal);
  const key = JSON.stringify([identity, listQuestion(ask)]);
  const warmed = warming.get(key);
  if (warmed && Date.now() - warmed.at < 10_000 && !outdated(warmed)) {
    const clear = () => {
      if (warming.get(key) === warmed) warming.delete(key);
    };
    void warmed.request.then(clear, clear);
    return warmed.request;
  }
  warming.delete(key);
  const known = pending.get(key);
  if (known && !outdated(known)) return known.request;
  const kept = `list:${listQuestion(ask)}`;
  const round = leadDataRound();
  // What was searched for, and who was found, stays off the device.
  const keeps = !ask.search?.trim();
  const request = readLeads(ask).then(
    (page) => {
      // Everything was forgotten meanwhile (a sign-out): so is this answer.
      if (keeps && round === leadDataRound())
        rememberLeadData(identity, kept, page);
      return page;
    },
    (error: unknown) => {
      if (noLongerTheirs(error)) dropLeadData(identity, kept);
      throw error;
    },
  );
  const entry = { at: Date.now(), request };
  pending.set(key, entry);
  const clear = () => {
    if (pending.get(key) === entry) pending.delete(key);
  };
  void request.then(clear, clear);
  return request;
}

/** Keep a completed warm-up until the list mounts, so a fast API cannot create
 * a second first-page request behind the desk. */
export function preloadFirstLeads(
  identity: string | null | undefined,
  ask: ListAsk,
) {
  if (!valid(identity)) return;
  const key = JSON.stringify([identity, listQuestion(ask)]);
  if (warming.has(key)) return;
  const request = readFirstLeads(identity, ask);
  const entry = { at: Date.now(), request };
  warming.set(key, entry);
  while (warming.size > MAX_ENTRIES)
    warming.delete(warming.keys().next().value!);
  void request.catch(() => {
    if (warming.get(key) === entry) warming.delete(key);
  });
}

/** The person has this list on screen. What was searched for stays off the
 *  device, so a search leaves the list before it. */
export function listOpened(identity: string | null | undefined, ask: ListAsk) {
  if (!valid(identity) || typeof window === "undefined") return;
  if (ask.search?.trim()) return;
  const store = read(identity);
  const opened = listQuestion(ask);
  if (store.opened !== opened) write({ ...store, opened });
}

/** The list the person opened last here, as it was asked for. */
export function lastListAsked(
  identity: string | null | undefined,
): { more: ListAsk["more"]; scope: ListAsk["scope"] } | null {
  if (!valid(identity) || typeof window === "undefined") return null;
  const { opened } = read(identity);
  if (!opened) return null;
  try {
    const [scope, owner, stage, search, test, pipeline, more] = JSON.parse(
      opened,
    ) as unknown[];
    // One seller's, a stage's, a pipeline's: opened from somewhere else.
    if (owner || stage || search || test || pipeline) return null;
    return {
      scope: scope as ListAsk["scope"],
      more: more as ListAsk["more"],
    };
  } catch {
    return null;
  }
}

/** A device-kept first page with one moved lead applied: it leaves a stage
 * list it no longer fits; elsewhere it is the newer row. */
function keptPage(key: string, page: LeadPage, row: LeadRow): LeadPage {
  let list: unknown;
  let more: unknown;
  try {
    [, , list, , , , more] = JSON.parse(key.slice("list:".length)) as unknown[];
  } catch {
    return page;
  }
  const at = page.leads.findIndex((lead) => lead.lead_id === row.lead_id);
  if (at < 0 || page.leads[at].revision >= row.revision) return page;
  const leads =
    (typeof list !== "string" || inStageList(row, list)) &&
    inWorkView(row, more as ListMore | null)
      ? page.leads.map((lead, index) => (index === at ? row : lead))
      : page.leads.filter((_, index) => index !== at);
  return { ...page, leads };
}

// The person moved a lead (lead-moves.ts): first reads already asked are
// stale, and what this device keeps follows the move at once.
onLeadMoved((row, moves) => {
  warming.clear();
  pending.clear();
  if (typeof window === "undefined") return;
  const identity = visit?.store.identity ?? onDevice()?.identity;
  if (!identity) return;
  const store = read(identity);
  let changed = false;
  const entries = { ...store.entries };
  for (const [key, entry] of Object.entries(entries)) {
    let value: unknown = entry.value;
    try {
      value = key.startsWith("list:")
        ? keptPage(key, entry.value as LeadPage, row)
        : key.startsWith("leads.desk:")
          ? deskWithMoves(entry.value as Desk, moves)
          : entry.value;
    } catch {
      // Unreadable: it goes with the next answer.
      continue;
    }
    if (value === entry.value) continue;
    entries[key] = { ...entry, value };
    changed = true;
  }
  if (changed) write({ ...store, entries });
});
