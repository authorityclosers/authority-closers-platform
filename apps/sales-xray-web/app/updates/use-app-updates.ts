"use client";

/**
 * One reading of "am I on the newest version" for the whole app: Settings, the
 * App updates page and the pop-up all show this. The server's release comes
 * from the website's own /health line; for the Android app's copy of the pages
 * from the signed manifest it downloads by, and which release that copy is from
 * the app itself. The store's version comes from the server's app settings.
 */
import { useMemo, useSyncExternalStore } from "react";

import { PLAY_LISTING, useStoreVersion } from "../app-compatibility-provider";
import { APP_STORE_URL } from "../apps/iphone";
import { isIPhoneApp, looksLikeApp } from "../in-app";
import {
  checkWebUpdate,
  closeApp,
  closesItself,
  openStoreUpdate,
  inPhoneApp,
  phoneStatus,
  restartIntoWebUpdate,
  webShell,
  type WebShell,
} from "../leads/native-phone";
import { releaseLabel } from "../telemetry";
import { keepPlace, takePlace } from "./arrival";
import {
  storeNews,
  waitingId,
  wayOf,
  type Facts,
  type Place,
} from "./update-state";

const CHECKED_KEY = "sx.updates.checked";
const WAIT_MS = 10_000;

export type AppFacts = Omit<Facts, "storeVersion" | "from"> & {
  /** The app's own version and where it came from; null in a browser. */
  app: { version: string; store: "direct" | "play" | null } | null;
};

/** What this build says it is; the Android app's copies said nothing until
 *  25 Dec 2026, and there the app knows. */
const builtRelease = () => releaseLabel(process.env.NEXT_PUBLIC_AC_RELEASE_ID);

const ownOf = (shell: WebShell | null) =>
  (shell?.on ? releaseLabel(shell.sha ?? undefined) : null) ?? builtRelease();

/** The release on screen, for the bell; undefined while the app hasn't said. */
export const ownRelease = (): string | null | undefined =>
  state.own ?? (inPhoneApp() && state.checking ? undefined : builtRelease());

function placeHere(): Place {
  if (typeof window === "undefined") return "website";
  if (isIPhoneApp(navigator.userAgent, window)) return "iphone";
  return looksLikeApp(navigator.userAgent, window) ? "android" : "website";
}

function lastChecked(): number | null {
  try {
    return Number(localStorage.getItem(CHECKED_KEY)) || null;
  } catch {
    return null;
  }
}

const START: AppFacts = {
  place: "website",
  own: null,
  served: null,
  shell: null,
  closes: false,
  checking: true,
  failed: false,
  checkedAt: null,
  app: null,
};

let state: AppFacts = START;
let reading: Promise<AppFacts> | null = null;
const listeners = new Set<() => void>();

function put(patch: Partial<AppFacts>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

/** The server answered, with nothing to compare by. */
class NoAnswer extends Error {}

async function readFresh(path: string): Promise<unknown> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WAIT_MS);
  try {
    const answer = await fetch(path, {
      cache: "no-store",
      credentials: "omit",
      headers: { accept: "application/json" },
      signal: stop.signal,
    });
    if (!answer.ok) throw new NoAnswer(`release_unread:${answer.status}`);
    return await answer.json().catch(() => {
      throw new NoAnswer("release_unread:format");
    });
  } finally {
    clearTimeout(timer);
  }
}

type Served = { release: string | null; at: number | null };

/** The release the website serves now. Throws when it can't be read. */
export async function servedRelease(): Promise<Served> {
  const { release_id: id } = ((await readFresh("/health")) ?? {}) as {
    release_id?: unknown;
  };
  return {
    release: typeof id === "string" ? releaseLabel(id) : null,
    at: null,
  };
}

/**
 * The release the Android app's copy can get: its signed manifest names it. The
 * website's own line won't do there: it may be ahead by the minutes the copy
 * takes to make, and an app's copy can answer /health itself. The app checks
 * the signature; this only reads the name.
 */
export async function publishedRelease(): Promise<Served> {
  const manifest = (await readFresh("/v1/app-web/manifest.json")) as {
    payload?: unknown;
  } | null;
  type Named = { sha?: unknown; commitAtMs?: unknown } | null;
  let named: Named = null;
  try {
    named = JSON.parse(String(manifest?.payload)) as Named;
  } catch {
    // Said below.
  }
  const sha = named?.sha;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha))
    throw new NoAnswer("release_unread:manifest");
  return {
    release: releaseLabel(sha),
    at: typeof named?.commitAtMs === "number" ? named.commitAtMs : null,
  };
}

/** Reads everything again. `ask` has the Android app look for new pages too. */
export async function refreshUpdates(ask = false): Promise<AppFacts> {
  // A quiet look under way doesn't stand for the one a person asked for.
  if (reading) {
    const under = reading;
    if (!ask) return under;
    await under.catch(() => undefined);
    if (reading && reading !== under) return reading;
  }
  put({
    checking: true,
    place: placeHere(),
    checkedAt: state.checkedAt ?? lastChecked(),
  });
  const mine = (async () => {
    const [first, found] = await Promise.all([webShell(), phoneStatus()]);
    let shell: WebShell | null = first;
    if (ask && shell?.on && shell.can.check)
      try {
        shell = (await checkWebUpdate()) ?? shell;
      } catch {
        // A slow download goes on in the app; what it has now is read below.
        shell = (await webShell()) ?? shell;
      }
    // The app draws its own copy and didn't say which: nothing to stand on.
    const silent = !shell && (found ? found.webShell === true : inPhoneApp());
    let served: Served | null = null;
    let offline = false;
    if (!silent)
      try {
        served = await (shell?.on ? publishedRelease() : servedRelease());
      } catch (error) {
        offline = !(error instanceof NoAnswer);
      }
    const failed = served === null;
    const checkedAt = failed ? state.checkedAt : Date.now();
    if (!failed)
      try {
        localStorage.setItem(CHECKED_KEY, String(checkedAt));
      } catch {
        // Said as never checked next time.
      }
    put({
      own: ownOf(shell),
      served: served ? served.release : state.served,
      servedAt: served ? served.at : state.servedAt,
      shell,
      closes: closesItself(),
      app: found && {
        version: found.version,
        store: found.store ?? null,
      },
      failed,
      offline,
      checking: false,
      checkedAt,
    });
    return state;
  })().finally(() => {
    if (reading === mine) reading = null;
  });
  reading = mine;
  return mine;
}

/** Only what the phone itself holds, without the internet: quick, and it works
 *  while the app is out of sight. */
export async function rereadPhone(): Promise<void> {
  const shell = await webShell();
  if (shell) put({ shell, own: ownOf(shell), closes: closesItself() });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The app as this phone has it, and what the server and the store have. */
export function useAppUpdates(): Facts & Pick<AppFacts, "app"> {
  const facts = useSyncExternalStore(
    subscribe,
    () => state,
    () => START,
  );
  const storeVersion = useStoreVersion();
  return useMemo(
    () => ({
      ...facts,
      from: facts.app?.store ?? null,
      storeVersion: storeNews(storeVersion, facts.place, facts.app),
    }),
    [facts, storeVersion],
  );
}

export const updatesNow = () => state;

/** The screen on show, as the app opens it again. */
const hereNow = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

export type Browser = { reload: () => void };
const BROWSER: Browser = { reload: () => window.location.reload() };

/**
 * Takes the waiting pages by the best way this app has. The Android app keeps
 * its signed copy, its start check and its way back in every one of them: a
 * swap and a close both end in the app's own start.
 */
export async function takeUpdate(
  facts: Facts = { ...state, storeVersion: null },
  browser: Browser = BROWSER,
): Promise<boolean> {
  if (!waitingId(facts)) return false;
  switch (wayOf(facts)) {
    case "reload":
      browser.reload();
      return true;
    case "swap":
      keepPlace(hereNow(), Date.now());
      if (await restartIntoWebUpdate()) return true;
      takePlace(Date.now());
      return false;
    case "close":
      keepPlace(hereNow(), Date.now());
      try {
        await closeApp();
        return true;
      } catch {
        takePlace(Date.now());
        return false;
      }
    case "hand":
      return false;
  }
}

/** The store's page for this app; nothing on the website. */
export async function takeStoreUpdate(
  facts: Facts,
  open: (href: string) => void = (href) => window.location.assign(href),
): Promise<void> {
  if (facts.place === "website" || facts.from === "direct") return;
  if (facts.place === "android" && facts.shell?.can.store)
    if (await openStoreUpdate()) return;
  open(facts.place === "iphone" ? APP_STORE_URL : PLAY_LISTING);
}

/** Tests: start over. */
export function resetUpdatesForTests(next: Partial<AppFacts> = {}) {
  reading = null;
  state = { ...START, ...next };
  for (const listener of listeners) listener();
}
