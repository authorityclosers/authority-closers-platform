"use client";

/**
 * The side Leads opens on: All, Inbound or Cold, one per person and company,
 * kept on this device.
 *
 * - What the person picked last stays.
 * - Without a pick, the first numbers decide, once: Inbound, unless Cold holds
 *   ten times as many leads or more. A seller's own list opens on Cold only
 *   where no Inbound lead is theirs.
 * - A company without leads decides nothing yet, and opens on Inbound.
 *
 * What comes in on the other side later, a slow network or an old number never
 * change it: Leads opens the same way each time.
 */
import type { SideNumbers, WorkView } from "./leads-client";
import {
  OPENING_COOKIE,
  openingFrom,
  withOpening,
  type ListSide,
} from "./opening-cookie";
import { lastView } from "./work-views";

const STORE = "sx:leads-side:";
const SIDES: readonly string[] = ["all", "inbound", "cold"];
const asSide = (value: string | null | undefined): ListSide | null =>
  value && SIDES.includes(value) ? (value as ListSide) : null;

/** Cold is where a company lives once it has this many leads to one Inbound. */
const COLD_TIMES = 10;

/** The numbers' own answer, or null while there is no lead to decide by. */
export function openingSide(
  numbers: SideNumbers,
  scope: "mine" | "team",
): "inbound" | "cold" | null {
  const inbound = numbers.inbound.leads;
  const cold = numbers.cold.imported;
  if (!inbound && !cold) return null;
  if (!cold) return "inbound";
  return (scope === "mine" ? !inbound : cold >= COLD_TIMES * inbound)
    ? "cold"
    : "inbound";
}

/** `person`: "<person id>:<company id>". A last view kept before this was
 *  kept by itself says its side too. */
export function usualSide(person: string): ListSide | null {
  try {
    return (
      asSide(window.localStorage.getItem(STORE + person)) ??
      asSide(new URLSearchParams(lastView(person) ?? "").get("side"))
    );
  } catch {
    return null;
  }
}

export function rememberSide(person: string, side: ListSide) {
  try {
    if (window.localStorage.getItem(STORE + person) !== side)
      window.localStorage.setItem(STORE + person, side);
  } catch {
    // Storage blocked: the numbers decide again at the next visit.
  }
  tellServer(person, side);
}

/** The server draws the same list at the next full load (opening-cookie.ts). */
function tellServer(person: string, side: ListSide) {
  const last = new URLSearchParams(lastView(person) ?? "");
  const view = (last.get("view") ?? "to_call") as WorkView;
  const plain = [...last.keys()].every(
    (key) => key === "side" || key === "view",
  );
  const now = openingFrom(document.cookie, person);
  if (plain ? now?.side === side && now.view === view : !now) return;
  const value = withOpening(
    document.cookie,
    person,
    plain ? { side, view } : null,
  );
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${OPENING_COOKIE}=${value}; Max-Age=${value ? 31536000 : 0}; Path=/; SameSite=Lax${secure}`;
}
