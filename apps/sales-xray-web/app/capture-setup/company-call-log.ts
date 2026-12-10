/**
 * Work-call logging is a company feature (owner, 10 Dec 2026, Google Play
 * "Plan A": Sales X-Ray goes back to Play with automatic call logging kept,
 * under the Enterprise CRM use of call history). Google's reviewer saw it as
 * an optional, dismissible extra, so:
 *
 * - it is offered only inside a company's workspace, never in Personal;
 * - it is set up, not "maybe later": no close button and no "optional";
 * - declining call history is a real answer with a next step: log each call
 *   yourself (open a lead, then Log a call), never a dead end in Android's
 *   settings.
 *
 * Pure words and checks here, so the Leads card, the first-run walk and
 * "Set up this phone" say the same thing.
 */

import type { WorkspaceAccessValue } from "../workspace-access";
import { notify } from "../notice-center";

/**
 * True in a company (organisation) workspace, false in Personal, null while
 * it isn't known yet (or outside the signed-in shell): then nothing is hidden
 * and the phone itself still refuses Personal before Android asks anything.
 */
export function inCompanyWorkspace(
  access: Pick<WorkspaceAccessValue, "context" | "workspaces"> | null,
): boolean | null {
  const tenant = access?.context?.tenantId;
  if (!tenant || !access?.workspaces) return null;
  const kind = access.workspaces.find(
    (item) => item.tenant_id === tenant,
  )?.kind;
  return kind ? kind === "organisation" : null;
}

/** The decline button on the call-history screens. */
export const LOG_BY_HAND_ACTION = "Log calls myself";

/** What the card and the walk say once call history was declined. */
export const DECLINED_LINE =
  "Call history isn't allowed, so calls aren't logged by themselves. Log each call yourself: open a lead, then Log a call.";

/** The notice after a decline: where manual logging is, with Leads one tap away. */
export const LOG_BY_HAND_NOTICE = {
  id: "log-calls-by-hand",
  title: "Log your calls yourself",
  message: "Open a lead, then tap Log a call to save how the call went.",
} as const;

/** Declined: say where manual logging is and offer Leads, in the app (no reload). */
export function logCallsByHand(): void {
  notify({
    id: LOG_BY_HAND_NOTICE.id,
    tone: "info",
    title: LOG_BY_HAND_NOTICE.title,
    message: LOG_BY_HAND_NOTICE.message,
    action: {
      label: "Open Leads",
      href: "/leads",
      icon: "none",
      run: () => undefined,
    },
    timeout: 12_000,
  });
}
