/**
 * Moving to another workspace, and what to say when it does not work.
 *
 * It was asked once and every failure read "Couldn't switch": a slow line, a
 * busy moment, an ended sign-in and a workspace one has left were all the same
 * notice, and the person had to try again by hand. Choosing a workspace twice
 * is the same as choosing it once, so a failure that can pass is asked again
 * quietly, and only what the person can do something about is said.
 */

import type { Notice } from "./notice-center";
import { OFFLINE_NOTICE } from "./shell/offline-watch";

export type Moved =
  /** The server is in the new workspace. */
  | "moved"
  /** This phone or computer has no line. */
  | "offline"
  /** The sign-in ended. */
  | "signed-out"
  /** The person is not in that workspace (any more). */
  | "gone"
  /** Nothing usable came back, however often it was asked. */
  | "busy"
  /** The caller let go. */
  | "stopped";

/** How long one try may take, and the pauses before the next ones. */
const TRY_MS = 7000;
const PAUSES_MS = [400, 1200, 2600];

/** Whether asking the same again can help. */
const passes = (status: number) =>
  status === 408 || status === 409 || status === 429 || status >= 500;

async function once(
  tenantId: string,
  signal: AbortSignal | undefined,
): Promise<Moved> {
  const control = new AbortController();
  const stop = () => control.abort();
  if (signal?.aborted) return "stopped";
  signal?.addEventListener("abort", stop);
  const timer = setTimeout(stop, TRY_MS);
  try {
    const response = await fetch("/v1/context", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: control.signal,
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ tenant_id: tenantId }),
    });
    if (response.ok) {
      const chosen = (await response.json()) as { tenant_id?: unknown } | null;
      // Never land in a workspace the server did not choose.
      return chosen?.tenant_id === tenantId ? "moved" : "gone";
    }
    if (response.status === 401) return "signed-out";
    return passes(response.status) ? "busy" : "gone";
  } catch {
    if (signal?.aborted) return "stopped";
    return typeof navigator !== "undefined" && navigator.onLine === false
      ? "offline"
      : "busy";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export async function moveToWorkspace(
  tenantId: string,
  {
    signal,
    pauses = PAUSES_MS,
  }: { signal?: AbortSignal; pauses?: readonly number[] } = {},
): Promise<Moved> {
  let end = await once(tenantId, signal);
  for (const pause of pauses) {
    if (end !== "busy") break;
    await new Promise((done) => setTimeout(done, pause));
    end = await once(tenantId, signal);
  }
  return end;
}

const NOTICE = "workspace-switch";

/** What to say, or null when the page itself shows it (the sign-in) or the
 *  person let go. */
export function movedNotice(
  end: Exclude<Moved, "moved">,
  name: string,
  again: () => void,
): Notice | null {
  if (end === "signed-out" || end === "stopped") return null;
  if (end === "gone")
    return {
      id: NOTICE,
      tone: "error",
      title: `${name} is not open to you`,
      message: "Ask its owner to add you again.",
    };
  if (end === "offline")
    return {
      // In the place of the app's own line, which goes when the line is back.
      id: OFFLINE_NOTICE,
      tone: "info",
      title: "No internet",
      message: `${name} opens by itself when you are back online.`,
      action: { label: "Try now", run: again },
      timeout: 0,
    };
  return {
    id: NOTICE,
    tone: "error",
    title: `${name} didn’t open`,
    message: "Sales XRay is slow to answer. Nothing was changed.",
    action: { label: "Try again", run: again },
  };
}

/** While it takes longer than a moment. */
export const movingNotice = (name: string): Notice => ({
  id: NOTICE,
  tone: "info",
  timeout: 60_000,
  title: `Opening ${name}`,
  message: "A slow line. This goes on by itself.",
});

let waiting: (() => void) | null = null;
/** Go on once the line is back; only for the last workspace that was asked. */
export function whenOnline(run: () => void) {
  if (waiting) window.removeEventListener("online", waiting);
  waiting = () => {
    waiting = null;
    run();
  };
  window.addEventListener("online", waiting, { once: true });
}
export function stopWaiting() {
  if (waiting) window.removeEventListener("online", waiting);
  waiting = null;
}
