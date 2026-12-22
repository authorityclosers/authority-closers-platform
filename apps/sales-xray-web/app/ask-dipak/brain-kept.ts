/**
 * Where Founders Brain stood the last time this device read it: the owner's
 * Home draws its row from this at once, in its place, while the read is on the
 * way, so nothing under it moves (dashboard/founders-brain-link.tsx). It is
 * kept for one person in one workspace, and only the two counts: never a
 * question or an answer.
 */
import type { Brain } from "./founders-brain-client";

const KEY = "sx:founders-brain";

export type KeptBrain = Readonly<{
  /** `${tenantId}:${personId}`. */
  who: string;
  answered: number;
  total: number;
}>;

/** The stored text, the same string until it changes. */
export function readKept(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function parseKept(raw: string | null): KeptBrain | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<KeptBrain> | null;
    return value &&
      typeof value.who === "string" &&
      Number.isInteger(value.answered) &&
      Number.isInteger(value.total)
      ? (value as KeptBrain)
      : null;
  } catch {
    return null;
  }
}

/** Keeps the counts for someone who may answer; forgets them for anyone else.
 *  Returns what a row may show. */
export function keepBrain(who: string | null, brain: Brain): KeptBrain | null {
  if (!who) return null;
  const kept =
    brain.enabled && brain.can_edit
      ? { who, answered: brain.answered, total: brain.total }
      : null;
  try {
    if (kept) window.localStorage.setItem(KEY, JSON.stringify(kept));
    else if (parseKept(readKept())?.who === who)
      window.localStorage.removeItem(KEY);
  } catch {
    // Not kept: the row waits for its read next time.
  }
  return kept;
}

/** The person and workspace a read belongs to. */
export const brainWho = (
  context: Readonly<{ tenantId: string; personId: string }> | null | undefined,
): string | null =>
  context ? `${context.tenantId}:${context.personId}` : null;

/** When this person last opened the answers here: what came later is new. */
const SEEN = "sx:founders-brain:seen:";

export function lastSeen(who: string | null): number {
  try {
    return Number(window.localStorage.getItem(`${SEEN}${who}`)) || 0;
  } catch {
    return 0;
  }
}

export function markSeen(who: string | null, at = Date.now()) {
  if (!who) return;
  try {
    window.localStorage.setItem(`${SEEN}${who}`, String(at));
  } catch {
    // Not kept: they show as new once more.
  }
}

/** The three lines on what this is show once, before the first answer. */
const MET = "sx:founders-brain:met:";

export function hasMet(who: string | null): boolean {
  try {
    return window.localStorage.getItem(`${MET}${who}`) === "1";
  } catch {
    return false;
  }
}

export function markMet(who: string | null) {
  try {
    window.localStorage.setItem(`${MET}${who}`, "1");
  } catch {
    // Not kept: the lines show once more.
  }
}
