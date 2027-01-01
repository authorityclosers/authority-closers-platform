/**
 * A seller's changes stay on this device until the server confirms them
 * (owner, 24 Oct 2026, P0: "all data must go to server and saved immediately
 * ... instant sync should be the first of all"; a tester's after-call
 * results of 23 Oct never reached the server).
 *
 * - A change is stored before it is sent and removed only when the server
 *   says yes. localStorage, written synchronously before the request starts,
 *   so a closed app, a lost connection or a busy server can't drop it in
 *   between; it survives restarts and app updates (an uninstall clears it, as
 *   it clears anything kept on the phone).
 * - No connection, a timeout, a busy server (408, 425, 429, 5xx) or a lapsed
 *   sign-in (401): it waits and goes again (5 s, 15 s, 1 min, 5 min, then
 *   every 10 min), oldest first, and at once on reconnect, on return to the
 *   app, at the next start and after signing in again (write-sync.tsx).
 * - One change the server keeps failing on is set aside after a few tries: the
 *   other leads' changes go on, and it is tried again after them. Once others
 *   get through, or it has failed for a while, it is shown on its own card, to
 *   send again or to drop. Later changes to the same lead still wait behind it.
 * - Each change keeps its command id, so the server applies it once however
 *   often it is sent. The same change asked for again while it waits reuses
 *   the waiting id instead of becoming a second change.
 * - A save waits SAVE_WAIT_MS for its answer, then it is one of the waiting:
 *   "Saving…" never hangs on a weak connection.
 * - Changes to one lead go in the order they were made. The second of two made
 *   on the same version of a lead goes on the version the first one left
 *   (nobody else's change can sit between them).
 * - A change sent again that the server now refuses (409: the lead changed
 *   meanwhile; other 4xx) is never forced through: it is kept as "needs a
 *   look" and shown, with its words, until the person sends it again on the
 *   lead as it is now (resendWrite) or closes it. Opening the lead keeps it.
 * - Changes belong to the person and workspace that made them, and are only
 *   sent again for them; logging out keeps them for the next sign-in here.
 *   Each says whose it is (SENDER_HEADER), so the server saves it nowhere else,
 *   and none is sent while a switch of workspace is under way.
 * - Only a seller's own entries wait (results, notes, stages, follow-ups,
 *   logged calls, new or edited leads, meetings, new tasks). Settings, bulk
 *   changes, assigning and deleting fail visibly as before: sending them hours
 *   later could surprise someone. A change of that kind to one lead, task or
 *   call ends after ONE_WAIT_MS without an answer, and its screen says so.
 */

import { useSyncExternalStore } from "react";

import { onWorkspaceChange } from "../workspace-change";

const KEY = "sx-writes:v1";
const DAY_MS = 24 * 3600 * 1000;
/** Kept this long, then shown as needing a look rather than sent so late. */
export const WRITE_MAX_AGE_MS = 30 * DAY_MS;
export const WRITE_BACKOFF_MS = [
  5_000,
  15_000,
  60_000,
  5 * 60_000,
  10 * 60_000,
] as const;

/** Failed by the server this often, a change no longer holds up the others. */
export const ASIDE_AFTER = 3;
/** Failing this long, it is shown even when nothing else has gone through. */
export const STUCK_AFTER_MS = 10 * 60_000;

/** How long a save waits for its answer on screen; then the phone keeps it. */
export const SAVE_WAIT_MS = 10_000;
/** A quiet send again may take longer: nobody is waiting on it. */
export const RESEND_WAIT_MS = 30_000;
/** How long a change that doesn't wait here is asked for: as long as a read. */
export const ONE_WAIT_MS = 20_000;

export type WriteState = "waiting" | "check";

export type QueuedWrite = Readonly<{
  /** The command id: the server applies a command once. */
  id: string;
  identity: string;
  url: string;
  method: string;
  body: string;
  /** What it is, in words ("A call result"). */
  label: string;
  /** The lead it changes, from the address or the meeting's owner. */
  lead: string | null;
  at: number;
  attempts: number;
  nextAt: number;
  state: WriteState;
  /** The last answer's status; 0 for no answer, null before any. */
  status: number | null;
  /** How often the server itself failed on it (5xx, or silent to the limit). */
  failures?: number;
  /** When it first failed there. */
  failedAt?: number;
  /** Another change for this person and workspace went through while it waited. */
  otherSaved?: boolean;
  /** Shown on its own: others get through, or it has failed for long. */
  stuck?: boolean;
}>;

export type WriteResult =
  | { kind: "sent"; response: Response }
  /** onDevice false: the phone's storage refused it; it waits only while the app runs. */
  | { kind: "kept"; onDevice: boolean }
  | { kind: "refused"; response: Response };

let identity: string | null = null;
/** From the tap on another workspace until its frame says who writes, or the
 *  switch was given up: nothing that waits is sent. */
let switching: "leaving" | "arrived" | null = null;
/** False after the phone's storage refused the list (full, or blocked). */
let storageOk = true;
let cache: QueuedWrite[] | null = null;
let sending = false;
let savedAt = 0;
let snapshot: WritesSnapshot | null = null;
const listeners = new Set<() => void>();

function emit() {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

const isWrite = (value: unknown): value is QueuedWrite => {
  const item = value as Partial<QueuedWrite> | null;
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.identity === "string" &&
    typeof item.url === "string" &&
    typeof item.method === "string" &&
    typeof item.body === "string" &&
    typeof item.at === "number" &&
    typeof item.nextAt === "number" &&
    (item.state === "waiting" || item.state === "check")
  );
};

/** Changes the person closed, by id and when: the IndexedDB copy may still hold
 *  one for a moment, and must never bring it back (persona QA, 31 Oct 2026). */
const CLOSED_KEY = `${KEY}:closed`;

function closedIds(): Map<string, number> {
  try {
    const raw = window.localStorage.getItem(CLOSED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Map(
      Array.isArray(parsed)
        ? parsed.filter(
            (pair): pair is [string, number] =>
              Array.isArray(pair) &&
              typeof pair[0] === "string" &&
              typeof pair[1] === "number",
          )
        : [],
    );
  } catch {
    return new Map();
  }
}

function rememberClosed(id: string) {
  const now = Date.now();
  const kept = [...closedIds()].filter(([, at]) => now - at < WRITE_MAX_AGE_MS);
  kept.push([id, now]);
  try {
    window.localStorage.setItem(CLOSED_KEY, JSON.stringify(kept.slice(-200)));
  } catch {
    // Not remembered: the mirror may show it once more.
  }
}

function items(): QueuedWrite[] {
  if (cache) return cache;
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    cache = Array.isArray(parsed) ? parsed.filter(isWrite) : [];
  } catch {
    cache = [];
  }
  return cache;
}

/**
 * A second copy in IndexedDB, written with durability "strict" so it reaches
 * the disk at once (Android session's test on the Note 8 Pro, 24 Oct 2026:
 * Chromium puts localStorage on disk a few seconds late, so a change saved
 * offline just before the app is swiped away could be lost). It survives app
 * updates and restarts like localStorage; read at the start and merged by
 * command id (loadWriteMirror). Without IndexedDB, or when it fails,
 * localStorage alone, quietly.
 */
export type WriteMirror = Readonly<{
  read(): Promise<QueuedWrite[] | null>;
  write(list: QueuedWrite[]): Promise<void>;
}>;

const MIRROR_DB = "sx-writes";
const MIRROR_STORE = "queue";
const MIRROR_KEY = "list";
let mirrorDb: Promise<IDBDatabase | null> | null = null;

function openMirror(): Promise<IDBDatabase | null> {
  mirrorDb ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    try {
      const request = indexedDB.open(MIRROR_DB, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore(MIRROR_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return mirrorDb;
}

export const INDEXED_MIRROR: WriteMirror = {
  async read() {
    const db = await openMirror();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const request = db
          .transaction(MIRROR_STORE, "readonly")
          .objectStore(MIRROR_STORE)
          .get(MIRROR_KEY);
        request.onsuccess = () => {
          const value: unknown = request.result;
          resolve(Array.isArray(value) ? value.filter(isWrite) : null);
        };
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  },
  async write(list) {
    const db = await openMirror();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(MIRROR_STORE, "readwrite", {
          durability: "strict",
        });
        tx.objectStore(MIRROR_STORE).put(list, MIRROR_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  },
};

let mirror: WriteMirror = INDEXED_MIRROR;
let mirrored: Promise<void> = Promise.resolve();

/** Which mirror to keep (tests); returns the one it replaces. */
export function setWriteMirror(next: WriteMirror): WriteMirror {
  const previous = mirror;
  mirror = next;
  return previous;
}

/** Settles once every copy asked for so far is written (tests). */
export const writesMirrored = () => mirrored;

function mirrorList(list: QueuedWrite[]) {
  // One at a time, in order; a failure leaves localStorage as the copy.
  const target = mirror;
  mirrored = mirrored.then(() => target.write(list)).catch(() => undefined);
}

/**
 * At the start: copies only the mirror holds (localStorage hadn't reached
 * the disk when the app was closed) join the list, one per command id. A
 * change sent meanwhile may come back once; the server applies a command
 * id once, so sending it again is harmless.
 */
export async function loadWriteMirror(): Promise<void> {
  let copy: QueuedWrite[] | null = null;
  try {
    copy = await mirror.read();
  } catch {
    copy = null;
  }
  if (!copy?.length) return;
  const mine = items();
  const known = new Set(mine.map((item) => item.id));
  const closed = closedIds();
  const missing = copy.filter(
    (item) => !known.has(item.id) && !closed.has(item.id),
  );
  if (missing.length) store([...mine, ...missing]);
}

/** True when the list is safely on the device. */
function store(next: QueuedWrite[]): boolean {
  cache = next;
  let kept = true;
  try {
    if (next.length) window.localStorage.setItem(KEY, JSON.stringify(next));
    else window.localStorage.removeItem(KEY);
  } catch {
    kept = false;
  }
  storageOk = kept;
  mirrorList(next);
  emit();
  return kept;
}

function update(id: string, change: (item: QueuedWrite) => QueuedWrite) {
  store(items().map((item) => (item.id === id ? change(item) : item)));
}

function remove(id: string) {
  store(items().filter((item) => item.id !== id));
}

/** Who writes now ("person:workspace"); null while signed out. */
export function setWriteIdentity(next: string | null) {
  switching = null;
  if (next === identity) return;
  identity = next;
  emit();
}

onWorkspaceChange((_, stage) => {
  switching = stage === "stayed" ? null : stage;
  if (!switching) void replayWrites({ force: true });
});

const COMMAND_KEYS = ["command_id", "commandId"] as const;
/** The moment of the tap: no part of what the change says. */
const TAP_KEY = "client_at";

function parseBody(body: BodyInit | null | undefined) {
  if (typeof body !== "string") return null;
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function commandOf(body: Record<string, unknown>): string | null {
  for (const key of COMMAND_KEYS) {
    const value = body[key];
    if (typeof value === "string" && value) return value;
  }
  return null;
}

function withCommand(body: Record<string, unknown>, id: string) {
  const next = { ...body };
  for (const key of COMMAND_KEYS) if (key in next) next[key] = id;
  return next;
}

/** The body without its command id, keys in order: the same change compares equal. */
function essence(body: Record<string, unknown>): string {
  const keys = Object.keys(body)
    .filter(
      (key) =>
        key !== TAP_KEY && !(COMMAND_KEYS as readonly string[]).includes(key),
    )
    .sort();
  return JSON.stringify(keys.map((key) => [key, body[key]]));
}

const LEAD = /\/leads\/([0-9a-f-]{36})(?:\/|$)/i;
/** One lead, task or call, or one of the like: the server answers such a change
 *  at once. Many leads, a file or a source may take their time. */
const ONE_THING =
  /\/lead-desk\/(?:leads|tasks|calls|meetings|tags|views|availability|team)\/[0-9a-f-]{36}(?:\/|$)/i;
const TASK = "A task";
const PRICE = "A price";

/** A seller's own entry, in words; null for a change that doesn't wait. */
export function writeLabel(method: string, url: string): string | null {
  const path = url.split("?")[0];
  if (method === "POST") {
    if (/\/leads\/[^/]+\/dispose$/.test(path)) return "A call result";
    if (/\/leads\/[^/]+\/notes$/.test(path)) return "A note";
    // Behind an answer that waits: sent first, the older quote would stand.
    if (/\/leads\/[^/]+\/price$/.test(path)) return PRICE;
    if (/\/leads\/[^/]+\/stage$/.test(path)) return "A stage change";
    if (/\/leads\/[^/]+\/follow-up$/.test(path)) return "A follow-up";
    if (/\/leads\/[^/]+\/calls\/phone$/.test(path)) return "A logged call";
    if (/\/leads\/[^/]+\/calls\/mistake$/.test(path))
      return "A call made by mistake";
    if (/\/leads\/[^/]+\/messages$/.test(path)) return "A message note";
    if (/\/leads\/[^/]+\/reopen$/.test(path)) return "A reopened lead";
    if (/\/leads\/[^/]+\/meetings$/.test(path)) return "A meeting";
    if (/\/meetings\/[^/]+\/(done|not-held)$/.test(path))
      return "A meeting result";
    if (/\/lead-desk\/leads$/.test(path)) return "A new lead";
    // A new one, on a lead or one's own.
    if (/\/lead-desk\/(?:leads\/[^/]+\/)?tasks$/.test(path)) return TASK;
  }
  if (method === "PATCH" && /\/lead-desk\/leads\/[^/]+$/.test(path))
    return "A lead's details";
  return null;
}

/** The lead's version a change was made on ("expected_revision"), if it says. */
const BASE_KEYS = ["expected_revision", "expectedRevision"] as const;

function baseOf(body: Record<string, unknown> | null): number | null {
  for (const key of BASE_KEYS) {
    const value = body?.[key];
    if (typeof value === "number") return value;
  }
  return null;
}

function onBase(body: Record<string, unknown>, revision: number) {
  const next = { ...body };
  for (const key of BASE_KEYS) if (key in next) next[key] = revision;
  return next;
}

/** The next call's time, as a call result, a stage change and a follow-up say it. */
const NEXT_CALL_KEYS = ["follow_up_at", "next_action_at", "at"] as const;

/** A time in a body, or NaN. */
const timeIn = (value: unknown) =>
  typeof value === "string" ? Date.parse(value) : NaN;

/**
 * A next call that was ahead when it was picked and went by while the change
 * waited here is due now: the server refuses a time gone by, and with it the
 * call's result. A task whose start went by is due now too (the server takes
 * none more than a day old), and one with an end keeps its length.
 */
function dueByNow(
  { label, at: since }: Pick<QueuedWrite, "label" | "at">,
  body: Record<string, unknown>,
) {
  const now = Date.now();
  const next = { ...body };
  if (label === TASK) {
    const starts = timeIn(next.starts_at);
    if (starts < now) {
      const lasts = timeIn(next.ends_at) - starts;
      next.starts_at = new Date(now).toISOString();
      if (lasts > 0) next.ends_at = new Date(now + lasts).toISOString();
    }
    return next;
  }
  for (const key of NEXT_CALL_KEYS) {
    const time = timeIn(next[key]);
    if (time > since && time < now) next[key] = new Date(now).toISOString();
  }
  return next;
}

/** The lead's version in an answer ({lead: {revision}}), or null. */
function revisionIn(text: string | null): number | null {
  if (!text) return null;
  const lead = parseBody(text)?.lead as { revision?: unknown } | undefined;
  return typeof lead?.revision === "number" ? lead.revision : null;
}

/** The lead's version now, from the server; null when it can't be read. */
async function revisionNow(lead: string): Promise<number | null> {
  try {
    const { response, text } = await ask(
      `/v1/lead-desk/leads/${encodeURIComponent(lead)}`,
      {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/json" },
      },
      RESEND_WAIT_MS,
    );
    return response.ok ? revisionIn(text) : null;
  } catch {
    return null;
  }
}

/** The server took the request and never answered it. */
class NoAnswerInTime extends Error {}

/**
 * One request with a limit: its answer and the answer's words, or a throw
 * once `ms` have passed (a line that stalls half way counts as no answer).
 */
function ask(
  url: string,
  init: RequestInit,
  ms: number,
): Promise<{ response: Response; text: string | null }> {
  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new NoAnswerInTime("no answer in time"));
      controller.abort();
    }, ms);
    fetch(url, { ...init, signal: controller.signal })
      .then(async (response) => ({
        response,
        // A copy: the caller still reads the answer itself, at once by then.
        text:
          typeof response.clone === "function"
            ? await response.clone().text()
            : null,
      }))
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

/** No answer, a timeout, a busy server, or a lapsed sign-in: send again later. */
const keepFor = (status: number) =>
  status === 0 ||
  status === 401 ||
  status === 408 ||
  status === 425 ||
  status === 429 ||
  status >= 500;

/** It didn't arrive: again later. `failed`: the server had it and failed. */
function later(id: string, status: number, failed = status >= 500) {
  const now = Date.now();
  update(id, (item) => {
    const failures = (item.failures ?? 0) + (failed ? 1 : 0);
    const failedAt = item.failedAt ?? (failed ? now : undefined);
    return {
      ...item,
      attempts: item.attempts + 1,
      status,
      failures,
      failedAt,
      stuck:
        item.stuck ||
        (failed &&
          failures >= ASIDE_AFTER &&
          failedAt !== undefined &&
          (item.otherSaved || now - failedAt >= STUCK_AFTER_MS)),
      nextAt:
        now +
        WRITE_BACKOFF_MS[Math.min(item.attempts, WRITE_BACKOFF_MS.length - 1)],
    };
  });
}

const isAside = (item: QueuedWrite) => (item.failures ?? 0) >= ASIDE_AFTER;

// A success can be minutes before the failing entry's next retry. Show its
// card now, and never use another workspace's success as evidence.
function saved(id: string, who: string) {
  savedAt = Date.now();
  store(
    items()
      .filter((item) => item.id !== id)
      .map((item) =>
        item.identity === who &&
        item.state === "waiting" &&
        item.attempts > 0 &&
        !item.otherSaved
          ? { ...item, otherSaved: true, stuck: isAside(item) }
          : item,
      ),
  );
}

/** Changes that go in their order: one lead's, one meeting's, else its own. */
const MEETING = /\/meetings\/([0-9a-f-]{36})(?:\/|$)/i;
const unlinkedMeeting = (item: QueuedWrite) =>
  !item.lead && MEETING.test(item.url);
const lineOf = (item: QueuedWrite) =>
  item.lead ?? MEETING.exec(item.url)?.[1] ?? item.id;

/** What waits for this person, oldest first: the queue, and behind it the
 *  lines that begin with a change set aside. */
function inOrder(who: string) {
  const waiting = items()
    .filter((item) => item.identity === who && item.state === "waiting")
    .sort((a, b) => a.at - b.at);
  // Older versions saved meeting results without a lead. Until those go,
  // we cannot tell which lead can safely pass them, or which they can pass.
  if (waiting.some(unlinkedMeeting)) return { queue: waiting, aside: [] };
  const lines = new Set(waiting.filter(isAside).map(lineOf));
  return {
    queue: waiting.filter((item) => !lines.has(lineOf(item))),
    aside: waiting.filter((item) => lines.has(lineOf(item))),
  };
}

/** When a round has something to send: the queue's first change, or the first
 *  of a line set aside, whichever is due sooner; 0 with nothing waiting. */
function nextRoundAt(who: string): number {
  const { queue, aside } = inOrder(who);
  const seen = new Set<string>();
  const heads = [
    ...queue.slice(0, 1),
    ...aside.filter((item) => {
      if (seen.has(lineOf(item))) return false;
      seen.add(lineOf(item));
      return true;
    }),
  ];
  return heads.length ? Math.min(...heads.map((item) => item.nextAt)) : 0;
}

const JSON_HEADERS = {
  accept: "application/json",
  "content-type": "application/json",
};

/** Whose change it is: in anyone else's session, or in another workspace, the
 *  server saves nothing and answers 425 (lead_desk/sender.py), so it waits. */
export const SENDER_HEADER = "x-lead-desk-sender";

const sentBy = (who: string, headers?: HeadersInit) => ({
  ...Object.fromEntries(new Headers(headers)),
  [SENDER_HEADER]: who,
});

/**
 * Send one write, keeping a seller's entry on this device until the server
 * says yes. "kept": it didn't arrive and waits to be sent again; "refused":
 * the server said no (the caller handles it as before). Anything that isn't
 * a seller's entry, or with nobody signed in, is simply sent.
 */
export async function sendWrite(
  url: string,
  init: RequestInit,
  writeLead?: string,
): Promise<WriteResult> {
  const method = (init.method ?? "GET").toUpperCase();
  const label = writeLabel(method, url);
  const parsed = label ? parseBody(init.body) : null;
  const command = parsed ? commandOf(parsed) : null;
  // Arrived in another workspace: the change is no longer the one's before.
  const who = switching === "arrived" ? null : identity;
  if (!label || !parsed || !command || !who) {
    // One that stalls ends as one that fails does, so "Saving…" never hangs.
    const response =
      ONE_THING.test(url) && !init.signal
        ? (await ask(url, init, ONE_WAIT_MS)).response
        : await fetch(url, init);
    return response.ok
      ? { kind: "sent", response }
      : { kind: "refused", response };
  }
  const same = essence(parsed);
  const alike = items().filter(
    (item) =>
      item.identity === who &&
      item.url === url &&
      item.method === method &&
      item.state === "waiting",
  );
  // The newest price stands: back to an earlier one is a change of its own,
  // after the one between, not that earlier one asked for again.
  const twin = (label === PRICE ? alike.slice(-1) : alike).find(
    (item) => essence(parseBody(item.body) ?? {}) === same,
  );
  const id = twin?.id ?? command;
  const lead = LEAD.exec(url)?.[1] ?? writeLead ?? twin?.lead ?? null;
  const body = JSON.stringify(withCommand(parsed, id));
  const kept = store([
    ...items().filter((item) => item.id !== id),
    {
      id,
      identity: who,
      url,
      method,
      body,
      label,
      lead,
      at: twin?.at ?? Date.now(),
      attempts: twin?.attempts ?? 0,
      failures: twin?.failures,
      failedAt: twin?.failedAt,
      otherSaved: twin?.otherSaved,
      stuck: twin?.stuck,
      // Its own send is on the way: the round leaves it alone until that ends.
      nextAt: Date.now() + SAVE_WAIT_MS,
      state: "waiting",
      status: null,
    },
  ]);
  // An earlier change to this lead still waits here: they go in their order,
  // or the server would refuse the earlier one for this one.
  if (
    lead &&
    items().some(
      (item) =>
        item.identity === who &&
        (item.lead === lead || unlinkedMeeting(item)) &&
        item.id !== id &&
        item.state === "waiting",
    )
  )
    return inTurn(id, kept);
  // On the way to another workspace: it waits, as the others do.
  if (switching) {
    later(id, 0);
    return { kind: "kept", onDevice: kept };
  }
  let response: Response;
  try {
    ({ response } = await ask(
      url,
      { ...init, body, headers: sentBy(who, init.headers) },
      SAVE_WAIT_MS,
    ));
  } catch (reason) {
    // Kept on the phone, or, when its storage refused, held while the app runs
    // (a corner card says so, with Try again): never dropped.
    later(id, 0, reason instanceof NoAnswerInTime);
    return { kind: "kept", onDevice: kept };
  }
  if (response.ok) {
    saved(id, who);
    return { kind: "sent", response };
  }
  if (keepFor(response.status)) {
    later(id, response.status);
    return { kind: "kept", onDevice: kept };
  }
  remove(id);
  return { kind: "refused", response };
}

/** Answers someone on screen waits for, by command id (inTurn). */
const awaited = new Map<string, Response | null>();

/** Send what waits, this change after the earlier ones, and say how it went. */
async function inTurn(id: string, onDevice: boolean): Promise<WriteResult> {
  awaited.set(id, null);
  const underWay = replaying !== null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        await replayWrites({ force: true });
        // A round already under way had not seen this one: once more.
        if (underWay && awaited.get(id) === null)
          await replayWrites({ force: true });
      })(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, SAVE_WAIT_MS);
      }),
    ]);
    const response = awaited.get(id);
    if (!response) return { kind: "kept", onDevice };
    return response.ok
      ? { kind: "sent", response }
      : { kind: "refused", response };
  } finally {
    clearTimeout(timer);
    awaited.delete(id);
  }
}

let replaying: Promise<void> | null = null;

/**
 * Send what waits for the person signed in now, oldest first; `force` sends
 * even what isn't due yet (Send now). A change that doesn't arrive stops the
 * round, so later changes never overtake it. One set aside (ASIDE_AFTER) goes
 * after the others and stops only its own lead's.
 */
export function replayWrites({ force = false } = {}): Promise<void> {
  const who = identity;
  if (!who || switching || typeof window === "undefined")
    return Promise.resolve();
  if (replaying) return replaying;
  // Cleared after it settles, even when it ends without waiting on anything.
  replaying = (async () => {
    sending = true;
    emit();
    try {
      const { queue, aside } = inOrder(who);
      /** Lines whose earlier change didn't go: the rest of each waits. */
      const held = new Set<string>();
      const behind = new Set(aside.map((item) => item.id));
      /** The queue's first isn't due yet: the queue waits, those aside go. */
      let queueWaits = false;
      for (const { id } of [...queue, ...aside]) {
        if (queueWaits && !behind.has(id)) continue;
        // The person moved on meanwhile: the rest waits for their return.
        if (switching || identity !== who) break;
        // As it is now: an earlier one's answer may have moved its version.
        const item = items().find((one) => one.id === id);
        if (!item || item.state !== "waiting" || held.has(lineOf(item)))
          continue;
        if (Date.now() - item.at > WRITE_MAX_AGE_MS) {
          update(item.id, (old) => ({ ...old, state: "check", stuck: false }));
          continue;
        }
        if (!force && item.nextAt > Date.now()) {
          if (behind.has(id)) held.add(lineOf(item));
          else queueWaits = true;
          continue;
        }
        const body = parseBody(item.body);
        let reply: { response: Response; text: string | null };
        try {
          reply = await ask(
            item.url,
            {
              method: item.method,
              body: body ? JSON.stringify(dueByNow(item, body)) : item.body,
              credentials: "same-origin",
              cache: "no-store",
              redirect: "error",
              headers: sentBy(who, JSON_HEADERS),
            },
            RESEND_WAIT_MS,
          );
        } catch (reason) {
          later(item.id, 0, reason instanceof NoAnswerInTime);
          break;
        }
        const { response } = reply;
        if (response.ok) {
          if (awaited.has(item.id)) awaited.set(item.id, response);
          saved(item.id, who);
          await moveNextOn(item, reply.text);
          continue;
        }
        if (keepFor(response.status)) {
          later(item.id, response.status);
          if (response.status < 500 || !behind.has(id) || !isAside(item)) break;
          held.add(lineOf(item));
          continue;
        }
        if (awaited.has(item.id)) {
          // Someone on screen waits for it: refused there, as a first try is.
          awaited.set(item.id, response);
          remove(item.id);
          continue;
        }
        update(item.id, (old) => ({
          ...old,
          state: "check",
          // Refused now, not stuck: its card asks to look at the lead first.
          stuck: false,
          status: response.status,
        }));
      }
    } finally {
      sending = false;
      emit();
    }
  })().finally(() => {
    replaying = null;
  });
  return replaying;
}

/**
 * The person's later changes to the same lead, made on the version this one
 * was made on, go on the version it left: only their own change sits between.
 */
async function moveNextOn(sent: QueuedWrite, text: string | null) {
  const base = baseOf(parseBody(sent.body));
  let lead = sent.lead;
  if (unlinkedMeeting(sent) && text) {
    const owner = (parseBody(text)?.lead as { lead_id?: unknown } | undefined)
      ?.lead_id;
    if (typeof owner === "string") lead = owner;
  }
  if (!lead || base === null) return;
  const next = items().filter(
    (item) =>
      item.identity === sent.identity &&
      item.lead === lead &&
      item.state === "waiting" &&
      baseOf(parseBody(item.body)) === base,
  );
  if (!next.length) return;
  const revision = revisionIn(text) ?? (await revisionNow(lead));
  if (revision === null) return;
  for (const { id } of next)
    update(id, (item) => {
      const body = parseBody(item.body);
      return body
        ? { ...item, body: JSON.stringify(onBase(body, revision)) }
        : item;
    });
}

/**
 * The person looked at the lead and sends a refused change again: it goes on
 * the lead as it is now. False when the lead can't be read (no internet): the
 * change stays as it was.
 */
export async function resendWrite(id: string): Promise<boolean> {
  const item = items().find((one) => one.id === id);
  if (!item || item.identity !== identity) return false;
  if (item.state === "waiting") {
    // Stuck, not refused: the same change, in its place, asked for once more.
    await replayWrites({ force: true });
    return !items().some((one) => one.id === id && one.state === "waiting");
  }
  let body = parseBody(item.body);
  if (!body) return false;
  if (item.lead && baseOf(body) !== null) {
    const revision = await revisionNow(item.lead);
    if (revision === null) return false;
    body = onBase(body, revision);
  }
  const now = Date.now();
  const again = JSON.stringify(dueByNow(item, body));
  update(id, (old) => ({
    ...old,
    body: again,
    state: "waiting",
    status: null,
    attempts: 0,
    failures: 0,
    failedAt: undefined,
    otherSaved: undefined,
    stuck: false,
    at: now,
    nextAt: now,
  }));
  await replayWrites({ force: true });
  return true;
}

/** Try storing on the phone again (Try again), then send what waits. */
export function retryStorage(): Promise<void> {
  store(items());
  return replayWrites({ force: true });
}

/** The person closed a change that needs a look: gone for good. */
export function discardWrite(id: string) {
  rememberClosed(id);
  remove(id);
}

/** Changes of the person signed in now that the server hasn't confirmed. */
export function unsentWrites(): QueuedWrite[] {
  const who = identity;
  return who ? items().filter((item) => item.identity === who) : [];
}

/** The words a person typed into a change, to show when it needs a look: a
 *  task's title, and the remark or note. */
export function writtenWords(item: QueuedWrite): string | null {
  const body = parseBody(item.body);
  const typed = (key: string) => {
    const value = body?.[key];
    return typeof value === "string" ? value.trim() : "";
  };
  const note = ["remark", "note", "notes", "text"].map(typed).find(Boolean);
  return [typed("title"), note].filter(Boolean).join(". ") || null;
}

/** When a task or a meeting was for, to show beside its words. */
export function writtenTime(item: QueuedWrite): string | null {
  const at = parseBody(item.body)?.starts_at;
  return typeof at === "string" && !Number.isNaN(Date.parse(at)) ? at : null;
}

/**
 * Before logging out: true to go ahead. With changes still waiting, the
 * person is asked; they stay on this phone either way and go when this
 * person signs in here again. Staying signed in sends them now.
 */
export function confirmLogOutWithUnsent(): boolean {
  const waiting = unsentWrites().filter((item) => item.state === "waiting");
  if (!waiting.length) return true;
  const what = [...new Set(waiting.map((item) => item.label.toLowerCase()))];
  const count =
    waiting.length === 1
      ? "1 change isn't"
      : `${waiting.length} changes aren't`;
  const sure = window.confirm(
    `${count} on Sales XRay yet (${what.join(", ")}). Stay signed in and ${
      waiting.length === 1 ? "it goes" : "they go"
    } as soon as Sales XRay answers. If you log out, ${
      waiting.length === 1 ? "it stays" : "they stay"
    } on this phone and ${
      waiting.length === 1 ? "goes" : "go"
    } when you sign in here again. Log out anyway?`,
  );
  if (!sure) void replayWrites({ force: true });
  return sure;
}

export type WritesSnapshot = Readonly<{
  /** Without the stuck ones, which are shown on their own. */
  waiting: number;
  check: readonly QueuedWrite[];
  /** Waiting changes the server keeps failing on while others may go. */
  stuck: readonly QueuedWrite[];
  sending: boolean;
  /** When the next round is due (nextRoundAt); 0 with nothing waiting. */
  nextAt: number;
  /** A waiting change needs the person signed in again. */
  signIn: boolean;
  /** A waiting change was sent and didn't go (no answer, or one to try again). */
  failed: boolean;
  /** The session is in another workspace than the one on screen (425). */
  elsewhere: boolean;
  /** The phone's storage refused the changes: they wait only while the app runs. */
  storageFull: boolean;
  /** When the oldest unsent change was made; 0 with none. */
  oldestAt: number;
  /** Every change on this phone not yet on the server, whoever made it (an uninstall deletes them all). */
  deviceTotal: number;
  savedAt: number;
}>;

const NONE: WritesSnapshot = {
  waiting: 0,
  check: [],
  stuck: [],
  sending: false,
  nextAt: 0,
  signIn: false,
  failed: false,
  elsewhere: false,
  storageFull: false,
  oldestAt: 0,
  deviceTotal: 0,
  savedAt: 0,
};

function read(): WritesSnapshot {
  if (snapshot) return snapshot;
  const mine = unsentWrites();
  const waiting = mine.filter((item) => item.state === "waiting");
  const stuck = waiting.filter((item) => item.stuck);
  snapshot = {
    waiting: waiting.length - stuck.length,
    check: mine.filter((item) => item.state === "check"),
    stuck,
    sending,
    nextAt: identity ? nextRoundAt(identity) : 0,
    signIn: waiting.some((item) => item.status === 401),
    failed: waiting.some((item) => item.attempts > 0 || item.status !== null),
    elsewhere: waiting.some((item) => item.status === 425),
    storageFull: !storageOk && mine.length > 0,
    oldestAt: mine.length ? Math.min(...mine.map((item) => item.at)) : 0,
    deviceTotal: items().length,
    savedAt,
  };
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY) return;
    cache = null;
    emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The same, outside React (tests). */
export const writesNow = () => read();

/** What waits, what needs a look, and whether a send is under way. */
export function useWrites(): WritesSnapshot {
  return useSyncExternalStore(subscribe, read, () => NONE);
}

/** For tests: forget everything. */
export function resetWrites() {
  cache = null;
  snapshot = null;
  identity = null;
  switching = null;
  storageOk = true;
  sending = false;
  savedAt = 0;
  replaying = null;
  awaited.clear();
  try {
    window.localStorage.removeItem(KEY);
    window.localStorage.removeItem(CLOSED_KEY);
  } catch {
    // Nothing kept.
  }
}
