/**
 * Whether Founders Brain is on for this person's company, for the places that
 * lead to it: the computer's side list and Ask Dipak's Brain tab. They stand
 * from the first frame with what this device last heard, and one quiet read
 * comes when that is missing or old. Only yes or no is kept, never a question,
 * an answer or a count.
 */
import { useEffect, useSyncExternalStore } from "react";

import { useWorkspaceAccess } from "../workspace-access";
import { brainWho } from "./brain-kept";
import { readBrain, type Brain } from "./founders-brain-client";

const KEY = "sx:founders-brain:on";
const OLD_MS = 6 * 3_600_000;
type Kept = Readonly<{ who: string; on: boolean; at: number }>;

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function parse(raw: string | null): Kept | null {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<Kept> | null;
    return typeof value?.who === "string" &&
      typeof value.on === "boolean" &&
      typeof value.at === "number"
      ? (value as Kept)
      : null;
  } catch {
    return null;
  }
}

/** Every read of the brain says it here. */
export function heardBrain(who: string | null, brain: Brain) {
  if (!who) return;
  try {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ who, on: brain.enabled, at: Date.now() }),
    );
  } catch {
    // Not kept: the places wait for their read next time.
  }
  listeners.forEach((listener) => listener());
}

let asking: string | null = null;

/** `quiet`: only what is kept, no read of its own. */
export function useBrainOn(quiet = false): boolean {
  const who = brainWho(useWorkspaceAccess()?.context);
  const kept = parse(useSyncExternalStore(subscribe, read, () => null));
  const mine = kept?.who === who ? kept : null;
  const at = mine?.at ?? 0;
  useEffect(() => {
    if (quiet || !who || asking === who || Date.now() - at < OLD_MS) return;
    const timer = window.setTimeout(() => {
      asking = who;
      readBrain()
        .then((brain) => heardBrain(who, brain))
        .catch(() => {})
        .finally(() => {
          asking = null;
        });
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [quiet, who, at]);
  return mine?.on ?? false;
}
