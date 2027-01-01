"use client";

/**
 * Whether a row leads to the map: in a company, once a lead or a customer this
 * person may read stands in a place on it. A new company sees no row to an
 * empty map. The rows stand from the first frame with what this device last
 * heard; one quiet read comes when that is old. Only yes or no and a time are
 * kept, never a city.
 */
import { useEffect, useSyncExternalStore } from "react";

import { brainWho } from "../ask-dipak/brain-kept";
import { useWorkspaceAccess } from "../workspace-access";

const KEY = "sx:map:places";
const AFTER_MS = 2_500;
/** A map with places keeps them; an empty one can fill any minute. */
const OLD_MS = { yes: 24 * 3_600_000, no: 10 * 60_000 } as const;
type Kept = Readonly<{ who: string; places: boolean; at: number }>;

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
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
      typeof value.places === "boolean" &&
      typeof value.at === "number"
      ? (value as Kept)
      : null;
  } catch {
    return null;
  }
}
const useKept = () => parse(useSyncExternalStore(subscribe, read, () => null));

/** Every read of the map says it here. */
export function heardPlaces(who: string | null, places: boolean) {
  if (!who) return;
  try {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ who, places, at: Date.now() } satisfies Kept),
    );
  } catch {
    // Not kept: the rows wait for their read next time.
  }
  listeners.forEach((listener) => listener());
}

/** For an outline drawn before it is known who is here. */
export const useMapStood = (): boolean => useKept()?.places === true;

/** Who was last asked for and when: a read that failed is not sent again at once. */
let asked = { who: "", at: 0 };

export function useMapDoor(): boolean {
  const access = useWorkspaceAccess();
  const company =
    access?.workspaces?.find(
      (workspace) => workspace.tenant_id === access.context?.tenantId,
    )?.kind === "organisation";
  const who = company ? brainWho(access?.context) : null;
  const kept = useKept();
  const mine = kept?.who === who ? kept : null;
  const places = mine?.places === true;
  const at = mine?.at ?? 0;
  useEffect(() => {
    if (!who || Date.now() - at < OLD_MS[places ? "yes" : "no"]) return;
    const timer = window.setTimeout(() => {
      // The side list, the menu and Results wait together: one of them asks.
      if (asked.who === who && Date.now() - asked.at < 60_000) return;
      asked = { who, at: Date.now() };
      // The shell is on every page: the read comes only when there is one.
      import("./map-client")
        .then(({ readDoor }) => readDoor())
        .then((door) => heardPlaces(who, door.places))
        .catch(() => {});
    }, AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [who, places, at]);
  return places;
}
