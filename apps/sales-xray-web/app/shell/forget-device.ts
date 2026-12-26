/**
 * Forgetting what this device keeps of a person's work, all of it at once:
 * every screen's last answer (kept-data.ts), Leads' lists (list-cache.ts) and,
 * once nobody is here, the calls this visit holds (calls-cache.ts).
 *
 * - Nobody is here (log out, a signed-out answer, a refusal): forgetPerson().
 *   It also lets go of who was here last, and keeps nothing more until
 *   somebody is confirmed again.
 * - The same person elsewhere (another company, removed from one, another
 *   role): announceWorkspaceChange() comes through here by itself.
 *
 * A new place that keeps answers is added here, nowhere else.
 */
import { forgetCalls } from "../calls-cache";
import { forgetAccess } from "../last-access";
import { forgetLeadData } from "../leads/list-cache-slot";
import { onWorkspaceChange } from "../workspace-change";
import { forgetKept } from "./kept-data";

function forgetAnswers(close = false): Promise<void> {
  forgetLeadData();
  return forgetKept(close);
}

export function forgetPerson(): Promise<void> {
  forgetAccess();
  forgetCalls();
  return forgetAnswers(true);
}

/** Refresh app data: the same person starts afresh. */
export const forgetDevice = () => forgetAnswers();

onWorkspaceChange(() => {
  void forgetAnswers();
});
