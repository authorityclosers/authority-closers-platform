"use client";

/**
 * Who has the way into Revenue leakage: the owner, an admin, a manager and a
 * viewer of a company. It counts everybody's leads, so a salesperson has no door
 * to it, and neither has a workspace of one's own.
 */
import { can } from "../organisation/roles";
import { useWorkspaceAccess } from "../workspace-access";

export function useLeakageDoor(): boolean {
  const access = useWorkspaceAccess();
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  return here?.kind === "organisation" && can(here.role, "team.view");
}
