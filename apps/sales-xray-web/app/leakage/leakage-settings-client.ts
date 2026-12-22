import { REVENUE_CHANGED } from "../dashboard/revenue-client";
import { deskJson, deskRequest } from "../leads/leads-client";
import type { LeakageSettings } from "./leakage-types";

/** Said on the window when the report's rules are saved here: a report on
 *  screen reads again. */
export const LEAKAGE_CHANGED = "sx-leakage-changed";

/** What an owner or a manager may set; a field left out stays as it is. 0 clears
 *  the follow-up routine and the amount of one sale. */
export type LeakageSettingsChange = Partial<{
  outcome_days: number;
  grace_minutes: number;
  quiet_days: number;
  routine_tries: number;
  typical_deal: number;
  days_off: string[];
}>;

export function readLeakageSettings(signal?: AbortSignal) {
  return deskRequest<LeakageSettings>("/leakage/settings", { signal });
}

export async function saveLeakageSettings(
  expectedRevision: number,
  change: LeakageSettingsChange,
): Promise<LeakageSettings> {
  const saved = await deskRequest<LeakageSettings>(
    "/leakage/settings",
    deskJson("PUT", { expected_revision: expectedRevision, ...change }),
  );
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LEAKAGE_CHANGED));
    // One sale's worth is the same one the month's target reads.
    if (change.typical_deal !== undefined)
      window.dispatchEvent(new Event(REVENUE_CHANGED));
  }
  return saved;
}
