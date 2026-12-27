/**
 * Where Leads keeps its last answers on this device (list-cache.ts), and
 * forgetting them: shell/forget-device.ts does it with everything else kept
 * here. Apart from the list's code, so those paths do not load Leads.
 */
export const LEADS_CACHE_SLOT = "sx:leads-cache:v1";

/** Moves when the lists are forgotten: what this visit holds goes with them,
 *  and an answer still on its way is not kept. */
let round = 0;
export const leadDataRound = () => round;

export function forgetLeadData() {
  round += 1;
  try {
    window.localStorage.removeItem(LEADS_CACHE_SLOT);
  } catch {
    // Storage refused: nothing was kept.
  }
}
