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
 * - Forgotten at log out, on a signed-out answer, on a change of company and
 *   by Refresh app data; older than a day counts as nothing.
 * - Never keep what is only allowed for a moment: a full phone number, a
 *   recording's address, a sign-in code. An answer that may hold one goes
 *   through forDevice (kept-safe.ts) first.
 */
import { useEffect, useState, useSyncExternalStore } from "react";

import { onWorkspaceChange } from "../workspace-change";

const DATABASE = "sx-kept";
const STORE = "screens";
/** Older than this, a kept screen is not worth a first look. */
export const KEPT_FOR_MS = 24 * 60 * 60 * 1000;
/** Per owner; the oldest goes first. Home alone keeps some thirty. */
export const KEPT_MOST = 80;

type Entry = { owner: string; name: string; at: number; value: unknown };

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
  entry !== undefined && now - entry.at < KEPT_FOR_MS && entry.at <= now + 1000;

/** Keep a screen's answer. Nothing is kept without an owner. */
export function keepData<T>(
  owner: string | null | undefined,
  name: string,
  value: T,
  now = Date.now(),
): void {
  if (!owner) return;
  const entry: Entry = { owner, name, at: now, value };
  memory.delete(keyOf(entry));
  memory.set(keyOf(entry), entry);
  const mine = [...memory.values()].filter((item) => item.owner === owner);
  const over = mine.slice(0, Math.max(0, mine.length - KEPT_MOST));
  for (const item of over) memory.delete(keyOf(item));
  void store.put(entry).catch(() => undefined);
  if (over.length) void store.drop(over).catch(() => undefined);
  tell();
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
    const next: Entry = { ...entry, value: change(entry.value as T) };
    memory.set(keyOf(entry), next);
    return store.put(next).catch(() => undefined);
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
  if (warmed?.owner === owner) return warmed.done;
  const asked = round;
  const started = { owner, done: Promise.resolve(), ready: false };
  started.done = (async () => {
    const entries = await store.all().catch(() => [] as Entry[]);
    if (asked !== round) return;
    const stale = entries.filter(
      (entry) => entry.owner !== owner || !fresh(entry),
    );
    if (stale.length) void store.drop(stale).catch(() => undefined);
    for (const entry of entries) {
      if (entry.owner !== owner || !fresh(entry)) continue;
      // Something newer from this visit stays.
      if (!memory.has(keyOf(entry))) memory.set(keyOf(entry), entry);
    }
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
  const now = useSyncExternalStore(
    subscribe,
    () => keptNow<T>(owner, name),
    () => null,
  );
  const asked = owner ? keyOf({ owner, name }) : null;
  const [first, setFirst] = useState<{ key: string; value: T } | null>(null);
  if (asked && now !== null && first?.key !== asked)
    setFirst({ key: asked, value: now });
  useEffect(() => {
    void warmKept(owner);
  }, [owner]);
  if (asked === null) return null;
  return first?.key === asked ? first.value : now;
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
 *  the next owner deletes whatever another one left). */
export function forgetKept(): Promise<void> {
  round += 1;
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
  memory.clear();
  warmed = null;
}
