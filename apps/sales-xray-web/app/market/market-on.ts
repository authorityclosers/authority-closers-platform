/**
 * Whether Your market is on for this person, for the places that lead to it:
 * the side list, the menu and Home's strip. They stand from the first frame
 * with what this device last heard; one quiet read comes when that is old.
 * Only yes or no, a number and two days are kept, never a name or a price.
 */
import { useEffect, useSyncExternalStore } from "react";

import { brainWho } from "../ask-dipak/brain-kept";
import { useWorkspaceAccess } from "../workspace-access";
import type { Market } from "./market-client";

export const MARKET_HREF = "/reports/market";
const KEY = "sx:market:on";
const OLD_MS = 6 * 3_600_000;
type Kept = Readonly<{
  who: string;
  on: boolean;
  /** It is on, and this person has not said yet what to look for. */
  ask?: boolean;
  /** How many others are on the board. */
  near: number;
  /** The day of the newest look, and of the newest one they opened. */
  last: string;
  opened: string;
  at: number;
}>;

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
      typeof value.on === "boolean" &&
      typeof value.near === "number" &&
      typeof value.last === "string" &&
      typeof value.opened === "string" &&
      typeof value.at === "number"
      ? (value as Kept)
      : null;
  } catch {
    return null;
  }
}

/** Every read of the market says it here; `opened`: they look at it now. */
export function heardMarket(
  who: string | null,
  market: Market,
  opened = false,
) {
  if (!who) return;
  const before = parse(read());
  const last = market.enabled
    ? [market.rivals_on ?? "", market.news_on ?? ""].sort()[1]
    : "";
  const kept: Kept = {
    who,
    on: market.enabled,
    ask: market.enabled && market.can_edit && market.asks === null,
    near: market.enabled ? market.rivals.length : 0,
    last,
    opened: opened ? last : before?.who === who ? before.opened : "",
    at: Date.now(),
  };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Not kept: the places wait for their read next time.
  }
  listeners.forEach((listener) => listener());
}

let asking: string | null = null;

/** What this device knows of it, or null while it is off here. */
export function useMarket(): Readonly<{
  ask: boolean;
  fresh: boolean;
}> | null {
  const who = brainWho(useWorkspaceAccess()?.context);
  const kept = parse(useSyncExternalStore(subscribe, read, () => null));
  const mine = kept?.who === who ? kept : null;
  const at = mine?.at ?? 0;
  useEffect(() => {
    if (!who || asking === who || Date.now() - at < OLD_MS) return;
    const timer = window.setTimeout(() => {
      // The side list, the menu and Home wait together: one of them asks.
      if (asking === who) return;
      asking = who;
      // The shell is on every page: the read comes only when there is one.
      import("./market-client")
        .then(({ readMarket }) => readMarket())
        .then((market) => heardMarket(who, market))
        .catch(() => {})
        .finally(() => {
          asking = null;
        });
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [who, at]);
  return mine?.on
    ? {
        ask: mine.ask === true,
        fresh: mine.near > 0 && mine.last > mine.opened,
      }
    : null;
}
export const useMarketOn = (): boolean => useMarket() !== null;
