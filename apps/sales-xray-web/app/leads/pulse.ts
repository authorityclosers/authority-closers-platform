/**
 * The app's one light question a minute (23 Dec 2026): has anything on my leads
 * changed? While the app is on screen it asks GET /v1/lead-desk/pulse, whose
 * mark moves with everything Leads shows. The Leads page reads its desk, its
 * numbers and its list again when the mark has moved; the badge and the
 * due-soon banner come in the same answer, without reads of their own.
 *
 * Where there is no answer to go by (a server that doesn't know the address
 * yet, no internet, a slow line, a refusal) every reader goes on exactly as it
 * did before, at its own pace, so nothing is ever read later than it was.
 */

import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";
import type { Badge } from "./badge-client";
import type { SoonItem } from "./due-soon";

export const PULSE_EVERY_MS = 60 * 1000;
/** Quiet minutes after which everything is read once more: time alone changes a
 *  few things too (a missed call asks for a call back for three days). */
export const QUIET_MINUTES = 5;
/** A question not answered by then counts as no answer. */
const WAIT_MS = 10 * 1000;
/** How long a server without the address, or one that refused, is left alone. */
const REST_MS = 10 * 60 * 1000;

export type Pulse = {
  /** The same words again: nothing Leads shows has changed since. */
  mark: string;
  /** The Leads badge; null when the question came with this very mark. */
  badge: Badge | null;
  /** The soonest thing due within the hour. */
  item: SoonItem | null;
};

/** One minute's answer, or null: read as before. */
type Listener = (pulse: Pulse | null) => void;

const listeners = new Set<Listener>();
let timer: number | null = null;
let asking = false;
// The mark whose badge this device holds: asked with, so the answer stays small,
// until the badge has not come for QUIET_MINUTES.
let held: string | null = null;
let quiet = 0;
let missed = 0;
let restUntil = 0;
let movedAt = -Infinity;

/** When the last answer that something changed came: a read begun before it may
 *  be older than that change (list-cache.ts). */
export const pulseMovedAt = () => movedAt;

/** A read of what the mark stands for didn't come: the next answer is news to
 *  everyone, so it is read again within the minute, as before. */
export function forgetPulse(): void {
  held = null;
  missed += 1;
}

function soonItem(value: unknown): SoonItem | null {
  const item = value as Partial<SoonItem> | null | undefined;
  return item &&
    typeof item.lead_id === "string" &&
    typeof item.words === "string" &&
    typeof item.at === "string"
    ? (item as SoonItem)
    : null;
}

function badgeOf(value: unknown): Badge | null {
  const badge = value as Partial<Badge> | null | undefined;
  return typeof badge?.overdue === "number" && typeof badge.to_call === "number"
    ? { overdue: badge.overdue, to_call: badge.to_call }
    : null;
}

/** The answer; null for none; "rest" where the address or Leads doesn't apply. */
async function readPulse(mark: string | null): Promise<Pulse | null | "rest"> {
  const controller = new AbortController();
  const late = setTimeout(() => controller.abort(), WAIT_MS);
  try {
    const response = await fetch(
      mark
        ? `/v1/lead-desk/pulse?mark=${encodeURIComponent(mark)}`
        : "/v1/lead-desk/pulse",
      {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { accept: "application/json" },
        signal: controller.signal,
      },
    );
    if ([401, 403, 404].includes(response.status)) return "rest";
    if (!response.ok) return null;
    const body = (await response.json()) as Record<string, unknown> | null;
    if (typeof body?.mark !== "string" || !body.mark) return null;
    const badge = badgeOf(body.badge);
    // Only this very mark comes without its badge.
    if (!badge && body.mark !== mark) return null;
    return { mark: body.mark, badge, item: soonItem(body.item) };
  } catch {
    return null;
  } finally {
    clearTimeout(late);
  }
}

const tell = (pulse: Pulse | null) =>
  [...listeners].forEach((listener) => listener(pulse));

async function beat() {
  if (asking || document.visibilityState !== "visible") return;
  if (Date.now() < restUntil) return tell(null);
  asking = true;
  // An answer for a workspace the page has left is dropped (owner bug #17).
  const asked = workspaceGeneration();
  const answer = await readPulse(quiet < QUIET_MINUTES - 1 ? held : null);
  if (asked !== workspaceGeneration()) return;
  asking = false;
  if (answer === "rest" || answer === null) {
    if (answer === "rest") restUntil = Date.now() + REST_MS;
    held = null;
    tell(null);
    return;
  }
  if (answer.mark !== held) movedAt = Date.now();
  held = answer.mark;
  quiet = answer.badge ? 0 : quiet + 1;
  tell({ ...answer, mark: `${missed}:${answer.mark}` });
}

onWorkspaceChange(() => {
  asking = false;
  held = null;
  restUntil = 0;
});

// Back in front: whatever was refused or missing is tried again at the next minute.
const onFront = () => {
  if (document.visibilityState === "visible") restUntil = 0;
};

/**
 * Once a minute while the app is on screen: the answer, or null for "read as
 * before". Everyone shares the one question.
 */
export function onPulse(listener: Listener): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    timer = window.setInterval(() => void beat(), PULSE_EVERY_MS);
    document.addEventListener("visibilitychange", onFront);
    window.addEventListener("focus", onFront);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size || timer === null) return;
    window.clearInterval(timer);
    timer = null;
    document.removeEventListener("visibilitychange", onFront);
    window.removeEventListener("focus", onFront);
  };
}
