"use client";

/**
 * Growth's "Still new", as long as the list it opens. The day's own numbers
 * are the sellers' leads added up, so a team's leave out a lead with no seller
 * yet; a computer's lists also leave older leads out.
 */
import { useStillNewCount } from "../dashboard/overdue";
import { isOver } from "./growth-months";
import type { Effort } from "./performance-client";

/** The same numbers with the leads still new as their lists count them.
 *  `waits`: they are on their way. A read that fails keeps the day's own. */
export function useStillNew<T extends Effort>(
  effort: T,
  person: string | null,
  /** False where they aren't on screen, or on a past day. */
  shown = true,
): { effort: T; waits: boolean } {
  const some = effort.inbound.backlog + effort.cold.backlog > 0;
  const asked = shown && !isOver(effort) && (effort.team || some);
  const who = effort.team ? "team" : (person ?? "mine");
  const inbound = useStillNewCount(asked, who, "inbound");
  const cold = useStillNewCount(asked, who, "cold");
  // Both or neither: one side of each would be a total of nothing.
  if (typeof inbound !== "number" || typeof cold !== "number")
    return { effort, waits: some && (inbound === "wait" || cold === "wait") };
  return {
    effort: {
      ...effort,
      inbound: { ...effort.inbound, backlog: inbound },
      cold: { ...effort.cold, backlog: cold },
    },
    waits: false,
  };
}
