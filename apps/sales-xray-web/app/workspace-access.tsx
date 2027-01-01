"use client";

import { createContext, useContext, useEffect, useMemo } from "react";

import { useUploadSession } from "./hooks/upload-session";
import type { SalesXrayWorkspace } from "./sales-xray-workspaces";

export type WorkspaceAccessStatus =
  | "loading"
  | "unauthenticated"
  | "ready"
  | "empty"
  | "unavailable"
  | "chooser"
  | "selecting";

export type WorkspaceAccessValue = Readonly<{
  status: WorkspaceAccessStatus;
  issuedCompanyLogin?: boolean;
  /** True only after the server has confirmed an authenticated AC session. */
  authenticated: boolean | null;
  /** Strictly parsed Sales Xray directory; never the operations workspace list. */
  workspaces?: readonly SalesXrayWorkspace[];
  /** Server-confirmed account, session and selected workspace identity. */
  context: Readonly<{
    personId: string;
    sessionId: string;
    tenantId: string;
    /** Their role in it, as the directory last said. */
    role?: string;
  }> | null;
  /**
   * False while the app stands on what this device last confirmed and the
   * server has not said in this start who is here. Absent where nothing opens
   * before that.
   */
  confirmed?: boolean;
  companiesOnly?: boolean;
  retry: () => void;
  /**
   * The server has selected this workspace (its POST /v1/context answered
   * with it): show it in place, without reloading the page (owner bug #17).
   * Absent where the page must reload instead.
   */
  switched?: (tenantId: string) => void;
  /** Open account access while keeping selected browser File objects. */
  requestAccountSignIn?: () => void;
  /** Return true only when this click may continue to the existing upload checks. */
  requestAnalysisAccess?: () => boolean;
}>;

export const WorkspaceAccessContext =
  createContext<WorkspaceAccessValue | null>(null);

export function WorkspaceAccessProvider({
  value,
  children,
}: Readonly<{
  value: WorkspaceAccessValue;
  children: React.ReactNode;
}>) {
  const upload = useUploadSession();
  const observation = useMemo(
    () => ({
      status: value.status,
      authenticated: value.authenticated,
      context: value.context,
    }),
    [value.authenticated, value.context, value.status],
  );
  useEffect(() => {
    upload?.observeAccount(observation);
  }, [observation, upload]);
  return (
    <WorkspaceAccessContext.Provider value={value}>
      {children}
    </WorkspaceAccessContext.Provider>
  );
}

export function useWorkspaceAccess() {
  return useContext(WorkspaceAccessContext);
}
