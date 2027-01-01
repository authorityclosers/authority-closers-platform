"use client";

import { useWorkspaceAccess } from "../../workspace-access";

/** The person's role in the open workspace, from whichever the app knows. */
export function useRoleHere(): string | null {
  const access = useWorkspaceAccess();
  const tenant = access?.context?.tenantId;
  return (
    access?.context?.role ??
    access?.workspaces?.find((one) => one.tenant_id === tenant)?.role ??
    null
  );
}
