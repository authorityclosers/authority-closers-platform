/**
 * Home's Later on a lead: its next call at another time, and what Home says
 * about it. Both Homes (this one and the Classic computer one) use it.
 *
 * A move the phone keeps (sync/write-queue.ts) is made as far as the seller
 * goes: it goes to Sales XRay by itself, so Home says the new time and that it
 * waits here, and nobody picks it a second time.
 */
import { LeadsError, setFollowUp, type LeadRow } from "../leads/leads-client";
import { notify } from "../notice-center";

/** `words`: the new time as Home says it ("Tomorrow, 10:00 AM"). Null when the
 *  move wasn't taken. */
export async function moveNextCall(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  at: Date,
  words: string,
): Promise<"saved" | "kept" | null> {
  try {
    await setFollowUp(lead, at);
    notify({
      id: "home-later",
      tone: "success",
      title: `Moved to ${words}`,
      timeout: 3000,
    });
    return "saved";
  } catch (reason) {
    if (reason instanceof LeadsError && reason.kept) {
      notify({
        id: "home-later",
        tone: "info",
        title: `Moved to ${words}`,
        message: reason.message,
      });
      return "kept";
    }
    notify({
      id: "home-later",
      tone: "error",
      title: "Not moved",
      message: "Try again.",
    });
    return null;
  }
}
