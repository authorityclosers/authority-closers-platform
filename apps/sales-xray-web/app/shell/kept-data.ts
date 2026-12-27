"use client";

/**
 * What a screen showed last, kept on this device for the person it was shown
 * to: the next opening of the app draws it at once and reads what is new
 * quietly behind it. In memory first (the same moment), then IndexedDB (the
 * next start).
 *
 * How to use it on a screen:
 *
 *   const owner = identityOf(access?.context);       // calls-cache.ts
 *   const last = useKept<Home>(owner, "home");       // null: nothing kept
 *   const shown = fresh ?? last;                     // never a skeleton over last
 *   // when the read answers:
 *   keepData(owner, "home", answer);
 *
 * - `owner` is the person, session and company together. Another one never
 *   sees it: a read asks for the exact owner, and starting for one owner
 *   deletes every other's.
 * - `name` says the screen and, when it has any, its filters
 *   ("calls:list:mine"). One small plain value each (what JSON can hold).
 * - Forgotten at log out, on a signed-out or refused answer, on a change of
 *   company or role and by Refresh app data (forget-device.ts); older than a
 *   day counts as nothing (totals and settings: three days, KEPT_LONG).
 * - An entry belongs to the build that wrote it (release.ts), is at most
 *   KEPT_LARGEST long, and all of them KEPT_ROOM: the oldest go first.
 * - Never keep what is only allowed for a moment: a full phone number, a
 *   recording's address, a sign-in code. An answer that may hold one is kept
 *   by keepAnswer (last-answer.ts for a screen): whole for this visit, and
 *   through forDevice (kept-safe.ts) on the device.
 */
import { useEffect, useState, useSyncExternalStore } from "react";

import { onWorkspaceChange } from "../workspace-change";
import { forDevice, noLongerTheirs } from "./kept-safe";
import { RELEASE } from "./release";

const DATABASE = "sx-kept";
const STORE = "screens";
/** Older than this, a kept screen is not worth a first look. */
export const KEPT_FOR_MS = 24 * 60 * 60 * 1000;
/** Totals over days and settings: a Monday opens with Friday's, not empty. */
export const KEPT_LONG_FOR_MS = 3 * KEPT_FOR_MS;
const KEPT_LONG =
  /^(?:settings:|results:|growth:(?:months|7|month)|home:(?:revenue|money|counts|team):)/;
/** Per owner; the oldest goes first. Home alone keeps some thirty. */
export const KEPT_MOST = 200;
/** One entry's length, and all of an owner's together (characters as stored). */
export const KEPT_LARGEST = 256 * 1024;
export const KEPT_ROOM = 4 * 1024 * 1024;

type Entry = {
  owner: string;
  name: string;
  at: number;
  value: unknown;
  /** The build that wrote it. */
  release?: string;
  size?: number;
  /** In this visit's memory only: the device's copy is the filtered one. */
  whole?: true;
  /** In this visit's memory only, and nowhere else. */
  visit?: true;
};

/** What the device hands back may be damaged: only whole entries count. */
const isEntry = (entry: unknown): entry is Entry =>
  !!entry &&
  typeof entry === "object" &&
  typeof (entry as Entry).owner === "string" &&
  typeof (entry as Entry).name === "string" &&
  Number.isFinite((entry as Entry).at) &&
  (entry as Entry).value !== undefined;

const sizeOf = (value: unknown): number => {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return Infinity;
  }
};

/** Where entries live between starts (IndexedDB; tests use a Map). */
export type KeptStore = {
  all: () => Promise<Entry[]>;
  put: (entry: Entry) => Promise<void>;
  drop: (entries: readonly Pick<Entry, "owner" | "name">[]) => Promise<void>;
  clear: () => Promise<void>;
};

const keyOf = (entry: Pick<Entry, "owner" | "name">) =>
  JSON.stringify([entry.owner, entry.name]);

function indexedStore(): KeptStore {
  let opening: Promise<IDBDatabase | null> | null = null;
  const open = () =>
    (opening ??= new Promise((resolve) => {
      if (typeof indexedDB === "undefined") return resolve(null);
      try {
        const request = indexedDB.open(DATABASE, 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore(STORE);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    }));
  const run = async <T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest<T> | void,
  ): Promise<T | undefined> => {
    const database = await open();
    if (!database) return undefined;
    return new Promise((resolve) => {
      try {
        const step = database.transaction(STORE, mode);
        const request = work(step.objectStore(STORE));
        step.oncomplete = () => resolve(request ? request.result : undefined);
        step.onerror = () => resolve(undefined);
        step.onabort = () => resolve(undefined);
      } catch {
        // Storage full or refused: the screen reads as if nothing were kept.
        resolve(undefined);
      }
    });
  };
  return {
    all: async () =>
      ((await run("readonly", (store) => store.getAll())) as Entry[]) ?? [],
    put: async (entry) => {
      await run("readwrite", (store) => store.put(entry, keyOf(entry)));
    },
    drop: async (entries) => {
      await run("readwrite", (store) => {
        for (const entry of entries) store.delete(keyOf(entry));
      });
    },
    clear: async () => {
      await run("readwrite", (store) => store.clear());
    },
  };
}

let store: KeptStore = indexedStore();
const memory = new Map<string, Entry>();
const listeners = new Set<() => void>();
/** Whose entries have been brought from the device, once per start. */
let warmed: { owner: string; done: Promise<void>; ready: boolean } | null =
  null;
/** Moves when everything is forgotten: a slower device read then stops. */
let round = 0;

const tell = () => listeners.forEach((listener) => listener());
const fresh = (entry: Entry | undefined, now = Date.now()) =>
  entry !== undefined &&
  now - entry.at <
    (KEPT_LONG.test(entry.name) ? KEPT_LONG_FOR_MS : KEPT_FOR_MS) &&
  entry.at <= now + 1000;
/** Signed out: an answer still on its way is not kept, until somebody is
 *  here again (warmKept). */
let closed = false;

/** On the device: filtered where memory has it whole; too long, not at all. */
function toDevice(entry: Entry): Promise<void> {
  const { whole, visit, ...kept } = entry;
  if (whole) kept.value = forDevice(entry.value);
  const done =
    visit || (entry.size ?? 0) > KEPT_LARGEST
      ? store.drop([entry])
      : store.put(kept);
  return done.catch(() => undefined);
}

/** The oldest go until what is left fits. */
function makeRoom(owner: string) {
  const mine = [...memory.values()].filter((item) => item.owner === owner);
  let count = mine.length;
  let room = 0;
  for (const item of mine)
    if ((item.size ?? 0) <= KEPT_LARGEST) room += item.size ?? 0;
  const over: Entry[] = [];
  for (const item of mine) {
    if (count <= KEPT_MOST && room <= KEPT_ROOM) break;
    over.push(item);
    count -= 1;
    if ((item.size ?? 0) <= KEPT_LARGEST) room -= item.size ?? 0;
  }
  for (const item of over) memory.delete(keyOf(item));
  if (over.length) void store.drop(over).catch(() => undefined);
}

function keep(entry: Entry) {
  if (closed) return;
  const made: Entry = {
    ...entry,
    release: RELEASE,
    size: sizeOf(entry.value),
  };
  memory.delete(keyOf(made));
  memory.set(keyOf(made), made);
  void toDevice(made);
  makeRoom(made.owner);
  tell();
}

/** Keep a screen's answer. Nothing is kept without an owner. */
export function keepData<T>(
  owner: string | null | undefined,
  name: string,
  value: T,
  now = Date.now(),
): void {
  if (owner) keep({ owner, name, at: now, value });
}

/** Keep an answer as it came for this visit, and on the device without what
 *  may not stay there (kept-safe.ts). */
export function keepAnswer<T>(
  owner: string | null | undefined,
  name: string,
  value: T,
  now = Date.now(),
): void {
  if (owner) keep({ owner, name, at: now, value, whole: true });
}

/** Keep an answer that may not be changed for the device: there only if nothing
 *  in it has to stay behind (kept-safe.ts), else for this visit alone. */
export function keepExact<T>(
  owner: string | null | undefined,
  name: string,
  value: T,
  now = Date.now(),
): void {
  if (!owner) return;
  const same = JSON.stringify(forDevice(value)) === JSON.stringify(value);
  keep({ owner, name, at: now, value, ...(same ? {} : { visit: true }) });
}

/** Keep an answer for this visit alone: never on the device. */
export function keepVisit<T>(
  owner: string | null | undefined,
  name: string,
  value: T,
  now = Date.now(),
): void {
  if (owner) keep({ owner, name, at: now, value, visit: true });
}

/** Only the newest `most` of a kind stay ("chat:", "report:"). */
export function keepNewest(
  owner: string | null | undefined,
  kind: string,
  most: number,
) {
  const names = [...memory.values()]
    .filter((entry) => entry.owner === owner && entry.name.startsWith(kind))
    .map((entry) => entry.name);
  for (const name of names.slice(0, Math.max(0, names.length - most)))
    forgetName(owner, name);
}

/** A read failed: what was kept stays, unless the server says it is no longer
 *  theirs to see, or gone. True then. */
export function refusedKept(
  owner: string | null | undefined,
  name: string,
  error: unknown,
): boolean {
  if (!noLongerTheirs(error)) return false;
  forgetName(owner, name);
  return true;
}

/** Let go of one entry of this owner's, in memory and on the device. */
export function forgetName(owner: string | null | undefined, name: string) {
  if (!owner) return;
  memory.delete(keyOf({ owner, name }));
  void store.drop([{ owner, name }]).catch(() => undefined);
  tell();
}

/** How long ago this was kept, or null when nothing is. */
export function keptAge(
  owner: string | null | undefined,
  name: string,
): number | null {
  const entry = owner ? memory.get(keyOf({ owner, name })) : undefined;
  return entry && fresh(entry) ? Math.max(0, Date.now() - entry.at) : null;
}

/**
 * Change what is kept under this name, in memory and on the device: done once
 * the device has it too. It stays as old as it was.
 */
export async function changeKept<T>(
  name: string,
  change: (value: T) => T,
): Promise<void> {
  // The start's first moments: the device's copy is still on its way.
  await warmed?.done;
  const kept = [...memory.values()].filter(
    (entry) => entry.name === name && entry.value !== null,
  );
  if (!kept.length) return;
  const writes = kept.map((entry) => {
    const value = change(entry.value as T);
    const next: Entry = { ...entry, value, size: sizeOf(value) };
    memory.set(keyOf(entry), next);
    return toDevice(next);
  });
  tell();
  await Promise.all(writes);
}

/** Let go of everything whose name starts so, in memory and on the device. */
export async function dropKept(start: string): Promise<void> {
  await warmed?.done;
  const gone = [...memory.values()].filter((entry) =>
    entry.name.startsWith(start),
  );
  if (!gone.length) return;
  for (const entry of gone) memory.delete(keyOf(entry));
  tell();
  await store.drop(gone).catch(() => undefined);
}

/** What is kept in memory right now, or null. */
export function keptNow<T>(
  owner: string | null | undefined,
  name: string,
): T | null {
  if (!owner) return null;
  const entry = memory.get(keyOf({ owner, name }));
  return entry && fresh(entry) ? (entry.value as T) : null;
}

/**
 * Bring this owner's screens from the device into memory, once a start; every
 * other owner's, and anything older than a day, is deleted. The frame calls
 * it as soon as it knows who is here.
 */
export function warmKept(owner: string | null | undefined): Promise<void> {
  if (!owner) return Promise.resolve();
  closed = false;
  if (warmed?.owner === owner) return warmed.done;
  const asked = round;
  const started = { owner, done: Promise.resolve(), ready: false };
  started.done = (async () => {
    const found: unknown = await store.all().catch(() => []);
    if (asked !== round) return;
    const all = Array.isArray(found) ? (found as unknown[]) : [];
    const mine = (entry: Entry) =>
      entry.owner === owner && entry.release === RELEASE && fresh(entry);
    const entries = all.filter(isEntry);
    if (entries.length < all.length) {
      // Damaged: nothing says whose a part of it is, so it all goes.
      void store.clear().catch(() => undefined);
      for (const entry of entries)
        if (mine(entry)) void store.put(entry).catch(() => undefined);
    }
    const stale = entries.filter((entry) => !mine(entry));
    if (stale.length) void store.drop(stale).catch(() => undefined);
    // The oldest first, as they were kept: the first to go when room is short.
    const here = [...memory.entries()];
    memory.clear();
    for (const entry of entries.filter(mine).sort((a, b) => a.at - b.at))
      memory.set(keyOf(entry), {
        ...entry,
        size: entry.size ?? sizeOf(entry.value),
      });
    // Something newer from this visit stays.
    for (const [key, entry] of here) {
      memory.delete(key);
      memory.set(key, entry);
    }
    makeRoom(owner);
    started.ready = true;
    tell();
  })();
  warmed = started;
  return started.done;
}

/** Memory, else the device: for code outside a component. */
export async function readKept<T>(
  owner: string | null | undefined,
  name: string,
): Promise<T | null> {
  const now = keptNow<T>(owner, name);
  if (now !== null || !owner) return now;
  await warmKept(owner);
  return keptNow<T>(owner, name);
}

/** What is kept and when it was; the same object until something newer is. */
function entryNow(
  owner: string | null | undefined,
  name: string,
): Entry | null {
  const entry = owner ? memory.get(keyOf({ owner, name })) : undefined;
  return entry && entry.value !== null && fresh(entry) ? entry : null;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * What this screen showed last, or null: at once from memory, a moment later
 * from the device. It stays the value the screen started with, so a fresh
 * answer the screen keeps itself never comes back through here.
 */
export function useKept<T>(
  owner: string | null | undefined,
  name: string,
): T | null {
  return useKeptSince<T>(owner, name)?.value ?? null;
}

/** The same, with when it was kept. */
export function useKeptSince<T>(
  owner: string | null | undefined,
  name: string,
): { value: T; at: number } | null {
  const now = useSyncExternalStore(
    subscribe,
    () => entryNow(owner, name),
    () => null,
  );
  const asked = owner ? keyOf({ owner, name }) : null;
  const [first, setFirst] = useState<{ key: string; entry: Entry } | null>(
    null,
  );
  if (asked && now !== null && first?.key !== asked)
    setFirst({ key: asked, entry: now });
  useEffect(() => {
    void warmKept(owner);
  }, [owner]);
  if (asked === null) return null;
  const entry = first?.key === asked ? first.entry : now;
  return entry as (Entry & { value: T }) | null;
}

/** The longest a screen waits for the device before it draws without it. */
export const KEPT_WAIT_MS = 400;

/**
 * True once this owner's screens are in memory (or the device takes too long):
 * a screen that opens with what it showed last stands in its outline until
 * then, so nothing is filled in between its first two frames.
 */
export function useKeptReady(owner: string | null | undefined): boolean {
  const ready = useSyncExternalStore(
    subscribe,
    () => !owner || (warmed?.owner === owner && warmed.ready),
    () => false,
  );
  const [late, setLate] = useState<string | null>(null);
  useEffect(() => {
    if (!owner) return;
    void warmKept(owner);
    const timer = setTimeout(() => setLate(owner), KEPT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [owner]);
  return ready || late === owner;
}

/** The longest log out waits for the device to answer that it is empty. */
export const FORGET_WAIT_MS = 1_000;

/** Log out, a signed-out answer, another company, Refresh app data. Memory is
 *  empty at once; a store that never answers holds nobody here (starting for
 *  the next owner deletes whatever another one left). `close`: nobody is here
 *  any more, so nothing more is kept either. */
export function forgetKept(close = false): Promise<void> {
  round += 1;
  closed = close;
  memory.clear();
  warmed = null;
  tell();
  return Promise.race([
    store.clear().catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, FORGET_WAIT_MS)),
  ]);
}

onWorkspaceChange(() => {
  void forgetKept();
});

/** Tests: another place to keep entries, and an empty memory. */
export function setKeptStoreForTests(next: KeptStore | null): void {
  store = next ?? indexedStore();
  round += 1;
  closed = false;
  memory.clear();
  warmed = null;
}
