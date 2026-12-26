/**
 * What each signed-in identity (person, session, workspace) has already
 * read, kept for the life of the tab (design system v2; orchestrator, 20
 * Oct: Home read the calls list Calls had read 4 s before, and Calls read
 * every row's report on every visit).
 *
 * - The calls list's first page: Calls and Home paint from it at once and
 *   refresh it quietly (stale while revalidating).
 * - Home's panels (summary, activity, time left, recent calls), the same way.
 * - Each call's insight from its report: read once, not on every visit.
 * - A deleted call leaves all of these, and what this device keeps of the
 *   lists for the next start of the app (forgetCall).
 *
 * Memory only: nothing goes to the browser's storage, a full reload starts
 * empty, and an identity never sees another's answers (the key carries the
 * person, the session and the workspace). A few identities at most are kept.
 */
import {
  acquisition,
  parseSubmissionLibraryPage,
  type SubmissionLibraryPage,
} from "./acquisition-client";
import type { KeptReports } from "./report-library/report-rows";
import { changeKept, dropKept } from "./shell/kept-data";

/** The Calls list's first read (and Home's, with owners). */
export const CALLS_LIST_READ =
  "/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true";

const MAX_IDENTITIES = 4;

type Shelf = {
  page?: SubmissionLibraryPage;
  panels: Record<string, unknown>;
  insights: Map<string, unknown>;
};
const shelves = new Map<string, Shelf>();

/** The person, session and company alone, as a server's own read of a page
 *  names whose it is (leads/leads-server.ts). */
export const sessionOf = (
  context:
    | { personId: string; sessionId: string; tenantId: string }
    | null
    | undefined,
): string | null =>
  context
    ? JSON.stringify([context.personId, context.sessionId, context.tenantId])
    : null;

/** The cache key for a signed-in context, or null without one. Their role in
 *  the company is part of it where it is known: what an owner read is never
 *  drawn for the same person as a seller. */
export function identityOf(
  context:
    | {
        personId: string;
        sessionId: string;
        tenantId: string;
        role?: string;
      }
    | null
    | undefined,
): string | null {
  return context
    ? JSON.stringify([
        context.personId,
        context.sessionId,
        context.tenantId,
        ...(context.role ? [context.role] : []),
      ])
    : null;
}

const isIdentity = (key: string | null | undefined): key is string =>
  typeof key === "string" && key.startsWith("[");

function shelf(identity: string): Shelf {
  let found = shelves.get(identity);
  if (found) {
    // Most recently used last, so the oldest goes first.
    shelves.delete(identity);
  } else {
    found = { panels: {}, insights: new Map() };
  }
  shelves.set(identity, found);
  while (shelves.size > MAX_IDENTITIES) {
    const oldest = shelves.keys().next().value;
    if (oldest === undefined) break;
    shelves.delete(oldest);
  }
  return found;
}

export function cachedCallsPage(
  identity: string | null | undefined,
): SubmissionLibraryPage | null {
  if (!isIdentity(identity)) return null;
  return shelves.get(identity)?.page ?? null;
}

export function rememberCallsPage(
  identity: string | null | undefined,
  page: SubmissionLibraryPage,
) {
  if (isIdentity(identity)) shelf(identity).page = page;
}

/** Home's panels, by name, as their last ready read states. */
export function cachedPanel<T>(
  identity: string | null | undefined,
  name: string,
): T | undefined {
  if (!isIdentity(identity)) return undefined;
  return shelves.get(identity)?.panels[name] as T | undefined;
}

export function rememberPanel(
  identity: string | null | undefined,
  name: string,
  value: unknown,
) {
  if (isIdentity(identity)) shelf(identity).panels[name] = value;
}

/** The identity's insight shelf (a fresh one without an identity). */
export function insightShelf<T>(
  identity: string | null | undefined,
): Map<string, T> {
  if (!isIdentity(identity)) return new Map<string, T>();
  return shelf(identity).insights as Map<string, T>;
}

/** Calls' newest page on this device (report-library/report-rows.ts). */
export const KEPT_REPORTS = "calls:reports";
/** Home's recent calls, by their name among Home's reads (home-load.ts). */
export const RECENT_PANEL = "panel:recent";
/** The longest a page waits for the device after a delete. */
const FORGET_WAIT_MS = 1_000;

const followers = new Set<(id: string) => void>();

/** Another list in memory that a deleted call leaves. */
export function onCallForgotten(follow: (id: string) => void) {
  followers.add(follow);
}

/** A call was deleted: it leaves every list here and on this device. Wait for
 *  it before a page load, or the next page draws the list with it still on. */
export async function forgetCall(id: string): Promise<void> {
  const others = <T extends { id: string }>(rows: readonly T[]): T[] =>
    rows.filter((row) => row.id !== id);
  for (const found of shelves.values()) {
    if (found.page)
      found.page = {
        ...found.page,
        submissions: others(found.page.submissions),
      };
    const recent = found.panels.recent as
      | { value?: { id: string }[] }
      | undefined;
    if (recent?.value)
      found.panels.recent = { ...recent, value: others(recent.value) };
    found.insights.delete(id);
  }
  for (const follow of followers) follow(id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all([
      dropKept(`report:${id}`),
      changeKept<KeptReports>(KEPT_REPORTS, (kept) => {
        const gone = kept.rows.find((row) => row.id === id);
        if (!gone) return kept;
        const { counts } = kept;
        return {
          ...kept,
          rows: others(kept.rows),
          counts: counts && {
            calls: counts.calls - 1,
            ready: counts.ready - (gone.ready ? 1 : 0),
            needs: counts.needs - (gone.needsReview ? 1 : 0),
          },
        };
      }),
      changeKept<{ value: { id: string }[] | null }>(
        `home:${RECENT_PANEL}`,
        (kept) => ({ ...kept, value: kept.value && others(kept.value) }),
      ),
    ]),
    new Promise((done) => {
      timer = setTimeout(done, FORGET_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** Forget everything (sign out, or a test between cases). */
export function forgetCalls() {
  shelves.clear();
}

const reading = new Map<string, Promise<SubmissionLibraryPage>>();

function abortable<T>(shared: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return shared;
  if (signal.aborted)
    return Promise.reject(
      new DOMException("The read was cancelled.", "AbortError"),
    );
  return new Promise<T>((resolve, reject) => {
    const stop = () =>
      reject(new DOMException("The read was cancelled.", "AbortError"));
    signal.addEventListener("abort", stop, { once: true });
    shared.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(error);
      },
    );
  });
}

/**
 * The identity's Calls list, read once however many ask at the same moment
 * (Calls, Home and the warm-up asked two to four times per load; the
 * speed-up session's measurements, 20 Oct). Each caller may give up with its
 * own signal; the shared read finishes for the others and fills the cache.
 * Under test, every read is its own, so tests see their own request.
 */
export function readCallsList(
  identity: string | null | undefined,
  signal?: AbortSignal,
): Promise<SubmissionLibraryPage> {
  const read = () =>
    acquisition(CALLS_LIST_READ).then((value) => {
      const page = parseSubmissionLibraryPage(value);
      rememberCallsPage(identity, page);
      return page;
    });
  if (!isIdentity(identity) || process.env.NODE_ENV === "test")
    return acquisition(CALLS_LIST_READ, { signal }).then((value) => {
      const page = parseSubmissionLibraryPage(value);
      rememberCallsPage(identity, page);
      return page;
    });
  let shared = reading.get(identity);
  if (!shared) {
    shared = read();
    reading.set(identity, shared);
    const done = () => {
      if (reading.get(identity) === shared) reading.delete(identity);
    };
    shared.then(done, done);
  }
  return abortable(shared, signal);
}

/**
 * Reads the calls list once for an identity that has none yet, when the app
 * is quiet, so Calls and Home open with their rows. A failure is silent: the
 * page reads for itself as before.
 */
export async function warmCallsList(identity: string | null | undefined) {
  if (!isIdentity(identity) || cachedCallsPage(identity)) return;
  try {
    await readCallsList(identity);
  } catch {
    // Only a head start; the page reads for itself.
  }
}
