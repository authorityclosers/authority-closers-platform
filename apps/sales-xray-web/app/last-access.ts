import { isCompanyApp } from "./in-app";
/**
 * Who this device last confirmed, in which workspace: the app opens on it at
 * once and checks behind it (the salesperson's cold start), and a check that
 * fails for a moment keeps the frame it had (v1.96 device polish, lane P: on
 * a backend 502 Leads swapped to the loading shell with "Workspace access
 * could not be checked", losing the header and everything on screen).
 *
 * Kept for a day on this device. Forgotten at log out, on a "signed out"
 * answer or a refusal, and on any page outside the signed-in app, so a next
 * person here never meets it. It opens the frame only: every read still asks
 * the server, which decides what this session may see.
 */
import { claimTyped } from "./leads/typed-text";

export const LAST_ACCESS_KEY = "sx.last-access";
/** Not confirmed for this long: the app waits for the check, as at first. */
export const LAST_ACCESS_FOR_MS = 24 * 60 * 60 * 1000;

type Choices = Readonly<{
  person_id?: string;
  selected_tenant_id: string | null;
  workspaces: readonly unknown[];
}>;

export function rememberAccess<T extends Choices>(
  choices: T,
  now = Date.now(),
): void {
  // Another person's drafts go before a page can show them.
  claimTyped(choices.person_id, choices.selected_tenant_id);
  try {
    if (choices.selected_tenant_id === null) return;
    window.localStorage.setItem(
      LAST_ACCESS_KEY,
      JSON.stringify({ at: now, choices }),
    );
  } catch {
    // Without storage a failed check shows the waiting frame, as before.
  }
}

export function keptAccess<T extends Choices>(now = Date.now()): T | null {
  try {
    const raw = window.localStorage.getItem(LAST_ACCESS_KEY);
    if (!raw) return null;
    const kept = JSON.parse(raw) as { at?: unknown; choices?: unknown } | null;
    const value = kept?.choices as Choices | null | undefined;
    if (
      typeof kept?.at === "number" &&
      now - kept.at < LAST_ACCESS_FOR_MS &&
      kept.at <= now + 60_000 &&
      value !== null &&
      typeof value === "object" &&
      typeof value.selected_tenant_id === "string" &&
      Array.isArray(value.workspaces) &&
      (!isCompanyApp() ||
        ![
          ...value.workspaces,
          ...((value as { salesXrayWorkspaces?: unknown[] })
            .salesXrayWorkspaces ?? []),
        ].some(
          (item) => (item as { kind?: string } | null)?.kind === "personal",
        ))
    )
      return value as T;
  } catch {
    // Unreadable: as if nothing were kept.
  }
  return null;
}

/**
 * The server has moved this person into another workspace: the next start, and
 * this one while its check is still out, open there. With one the kept list
 * doesn't name yet (just joined), the next start waits for the check.
 */
export function movedAccess(tenantId: string): void {
  const kept = keptAccess();
  if (
    !kept?.workspaces.some(
      (item) =>
        (item as { tenant_id?: unknown } | null)?.tenant_id === tenantId,
    )
  )
    return forgetKeptAccess();
  const moved = { ...kept, selected_tenant_id: tenantId };
  if (opening) opening = moved;
  rememberAccess(moved);
}

export function forgetAccess(): void {
  opening = null;
  forgetKeptAccess();
}

function forgetKeptAccess(): void {
  try {
    window.localStorage.removeItem(LAST_ACCESS_KEY);
  } catch {
    // Nothing kept.
  }
}

let opening: Choices | null | undefined;

/**
 * What this start of the app opens on, read once: the same object every time,
 * until the check has answered (openingAnswered) or it is forgotten.
 */
export function openingAccess<T extends Choices>(): T | null {
  if (isCompanyApp()) return null;
  if (opening === undefined) opening = keptAccess();
  return opening as T | null;
}

/** The check answered: from here on its answer shows, never the kept one. */
export function openingAnswered(): void {
  opening = null;
}

/** Tests: the app starts again. */
export function startAgainForTests(): void {
  opening = undefined;
}
