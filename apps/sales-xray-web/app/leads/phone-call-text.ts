/**
 * Words for a call the seller's phone logged by itself (UX study item 5): one
 * made from the phone dialer or taken on the phone, not from the lead's Call
 * button. The lead's History shows them.
 */

import { lengthWords } from "../report-library/call-words";
import type { LeadEvent } from "./leads-client";

/** 3:12, the way a phone's call log shows talk time. */
export function clockTime(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** A call the seller's phone logged by itself, made outside the lead's Call
 *  button. Its length in words, as Calls says it: "7:06" beside the row's own
 *  "2:24 pm" read as a second time of day. */
export function phoneCallText(
  event: LeadEvent,
  who: string,
): { title: string; detail?: string } {
  if (event.confirmation === "not_confirmed")
    return {
      title: `${who} called · Not confirmed`,
      detail: "Pick what happened in the after-call question.",
    };
  const talk = event.duration_seconds
    ? lengthWords(event.duration_seconds)
    : "";
  const own = who === "You";
  const theirs = own ? "your" : `${who}'s`;
  switch (event.direction) {
    case "incoming":
      return {
        title: `They called ${own ? "you" : who}${talk ? ` · ${talk}` : ""}`,
        detail: "From the phone's call log",
      };
    case "missed":
      return {
        title: "Missed call from them",
        detail: `On ${theirs} phone. Call them back.`,
      };
    case "rejected":
      return {
        title: `${who} cut their call`,
        detail: "From the phone's call log",
      };
    case "blocked":
      return {
        title: "Their call was blocked",
        detail: `On ${theirs} phone`,
      };
    default:
      return {
        title: `${who} called · ${talk || (event.connected === true || event.outcome === "connected" ? "Connected" : "Not connected")}`,
        detail:
          event.ring_seconds != null
            ? `Rang about ${lengthWords(event.ring_seconds)}`
            : "From the phone dialer",
      };
  }
}
