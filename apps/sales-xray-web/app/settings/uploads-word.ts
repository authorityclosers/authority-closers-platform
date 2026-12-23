/**
 * This phone's own uploads in a word, for its row in Settings and on Phone &
 * alerts: On, Off, or Look (amber) while calls wait. Null where no phone app
 * answers, or one that can't send calls by itself. Pure.
 */
import type { AutoCaptureStatus } from "../leads/native-phone";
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

export function uploadsWord(
  status: AutoCaptureStatus | null,
  /** The seller's answer to automatic analysis, where the screen has read it. */
  choice?: AutoAnalysisState,
): { text: string; wants?: boolean } | null {
  if (!status || withoutCallHistory(status)) return null;
  if (status.on) {
    // Turned off in Privacy: this phone's switch follows (auto-capture-panel).
    if (choice === "off") return { text: "Off" };
    // New terms to agree to, or something this phone doesn't allow: its calls wait.
    if (choice === "ask" || gapHere(status, null)) return LOOK;
  }
  if (status.health && HOLDS.has(status.health)) return LOOK;
  return { text: status.on ? "On" : "Off" };
}
