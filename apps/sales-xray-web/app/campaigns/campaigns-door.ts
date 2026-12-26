"use client";

/**
 * Who has the way into Campaigns: those who manage its leads (owner, admin, sales manager), as the
 * server asks (lead_desk/ads_http.py). It shows what the company pays.
 */
import { can } from "../organisation/roles";
import { useWorkspaceAccess } from "../workspace-access";

export function useCampaignsDoor(): boolean {
  const access = useWorkspaceAccess();
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  return here?.kind === "organisation" && can(here.role, "leads.manage");
}
