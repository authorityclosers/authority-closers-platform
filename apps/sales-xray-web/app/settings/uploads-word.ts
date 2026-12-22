/**
 * This phone's own uploads in a word, for its row in Settings and on Phone &
 * alerts: On, Off, or Look (amber) while calls wait. Null where no phone app
 * answers. Pure.
 */
import type { AutoCaptureStatus } from "../leads/native-phone";

/** What waits on this phone: a hold with a reason is one to look at. */
const HOLDS = new Set([
  "profile",
  "allowance",
  "signed_out",
  "consent",
  "terms",
  "notices",
  "workspace",
  "folder",
  "network",
  "access",
  "review",
]);

export function uploadsWord(
  status: AutoCaptureStatus | null,
): { text: string; wants?: boolean } | null {
  if (!status?.supported) return null;
  if (status.health && HOLDS.has(status.health))
    return { text: "Look", wants: true };
  return { text: status.on ? "On" : "Off" };
}
