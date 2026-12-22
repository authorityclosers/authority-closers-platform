import { useWorkspaceAccess } from "../workspace-access";

/** Whose calls these are: the person, the session and the workspace. */
export function useIdentity() {
  const access = useWorkspaceAccess();
  const context =
    access?.authenticated === true && access.status === "ready"
      ? access.context
      : null;
  const workspace = access?.workspaces?.find(
    (item) => item.tenant_id === context?.tenantId,
  );
  return {
    access,
    context,
    identity: context
      ? JSON.stringify([context.personId, context.sessionId, context.tenantId])
      : null,
    organisation: workspace?.kind === "organisation",
  };
}
