/**
 * This phone's own uploads in a word, for its row in Settings and in Privacy:
 * On, Off, Look (amber) while calls wait, or By hand where the phone can't send
 * them by itself: the same facts as the Call uploads screen it opens. Null where
 * no phone app answers. Pure.
 */
import type { AutoCaptureStatus, SetupStatus } from "../leads/native-phone";
import type { AutoAnalysisState } from "./auto-analysis-client";
import { gapHere, withoutCallHistory } from "./call-uploads/call-uploads-rules";

/** What waits on this phone: a hold with a reason is one to look at. */
const HOLDS = new Set([
  "profile",
  "allowance",
  "signed_out",
  "consent",
  "terms",
  "notices",
  "calls",
  "workspace",
  "folder",
  "network",
  "access",
  "review",
]);

const LOOK = { text: "Look", wants: true };
const BY_HAND = { text: "By hand" };

export function uploadsWord(
  status: AutoCaptureStatus | null,
  /** The seller's answer to automatic analysis, where the screen has read it. */
  choice?: AutoAnalysisState,
  /** The phone's own checklist, where the screen has read it. */
  setup: SetupStatus | null = null,
): { text: string; wants?: boolean } | null {
  if (!status) return null;
  // Its Phone app keeps the recordings to itself, or this build has no call history.
  if (setup?.recorder?.kind === "private" || withoutCallHistory(status))
    return BY_HAND;
  if (status.on) {
    // Turned off in Privacy: this phone's switch follows (auto-capture-panel).
    if (choice === "off") return { text: "Off" };
    // New terms to agree to, something this phone doesn't allow, or its call recording is off.
    if (
      choice === "ask" ||
      gapHere(status, setup) ||
      setup?.recorder?.recording === "off"
    )
      return LOOK;
  }
  if (status.health && HOLDS.has(status.health)) return LOOK;
  return { text: status.on ? "On" : "Off" };
}
