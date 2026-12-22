/**
 * The stages a seller moves leads to most, first in the stage pickers
 * (SX-KAVITA-1222, Dipak for Kavita's sellers, 22 Dec 2026: "Finding stages
 * takes too long"; they live in Interested and Demo Done). Each person's own,
 * kept on this device per workspace: their last moves into one of the
 * company's open, reached stages (kinds Follow-up and Interested, whatever the
 * company calls them), never Lost, Junk or Won, which close the lead. The
 * pickers show the top few above their full list; the list and the pipeline's
 * order stay as the owner set them.
 */

/** The moves remembered: enough to say "most", few enough to follow a change. */
export const KEEP = 20;
/** At most this many on top. */
export const TOP = 3;

const PREFIX = "sx-used-stages:";
const KINDS: ReadonlySet<string> = new Set(["follow_up", "interested"]);

/** Whether a stage of this kind counts (open and reached, never closing). */
export function countsAsUsed(kind: string | null | undefined): boolean {
  return !!kind && KINDS.has(kind);
}

function read(account: string): string[] {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(PREFIX + account) ?? "[]",
    );
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

/** A move made by this person (`account`: workspace and person, or null when
 *  unknown, then nothing is kept). */
export function noteStageUsed(
  account: string | null,
  step: string | null | undefined,
  kind: string | null | undefined,
): void {
  if (!account || !step || !countsAsUsed(kind)) return;
  const moves = [...read(account), step].slice(-KEEP);
  try {
    window.localStorage.setItem(PREFIX + account, JSON.stringify(moves));
  } catch {
    // A full or blocked storage only loses the order, never the move.
  }
}

/**
 * Up to `top` of `items` this person moved leads to most, most first (a tie:
 * the latest first). Only items that count (open, reached stages); the rest of
 * the list is the caller's, unchanged.
 */
export function usedMost<T extends { step?: string | null; kind: string }>(
  account: string | null,
  items: readonly T[],
  top = TOP,
): T[] {
  if (!account) return [];
  const count = new Map<string, number>();
  const last = new Map<string, number>();
  read(account)
    .slice(-KEEP)
    .forEach((step, index) => {
      count.set(step, (count.get(step) ?? 0) + 1);
      last.set(step, index);
    });
  const seen = new Set<string>();
  return items
    .filter((item) => {
      const step = item.step;
      if (!step || !count.has(step) || !countsAsUsed(item.kind)) return false;
      if (seen.has(step)) return false;
      seen.add(step);
      return true;
    })
    .sort(
      (a, b) =>
        count.get(b.step!)! - count.get(a.step!)! ||
        last.get(b.step!)! - last.get(a.step!)!,
    )
    .slice(0, top);
}
