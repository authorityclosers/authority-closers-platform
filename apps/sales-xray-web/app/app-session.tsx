"use client";

import { RefreshCw } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import {
  dropEarlyReads,
  earlyFetch,
  WORKSPACE_IDENTITY_PATH,
} from "./early-reads";
import { forgetAccess } from "./last-access";
import { ConsentRenewal } from "./consent-renewal";
import { PhoneOnboarding } from "./leads/phone-onboarding";
import { PurchaseShell } from "./plans/purchase-shell";
import styles from "./plans/plans.module.css";
import { readSalesXrayWorkspaces } from "./sales-xray-workspaces";
import { isShellRoute, PURCHASE_ROUTES } from "./session-routes";
import { parseWorkspaceChoices, StandaloneStudio } from "./standalone-studio";
import { WorkspaceLeadsPrompt } from "./workspace-leads-prompt";
import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "./workspace-access";

export { isShellRoute } from "./session-routes";

/** Confirm the same AC identity/directory without mounting the app frame. */
function PurchaseSession({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [access, setAccess] = useState<Omit<
    WorkspaceAccessValue,
    "retry"
  > | null>(null);
  const retry = () => {
    dropEarlyReads();
    setAccess(null);
    setAttempt((value) => value + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const response = await earlyFetch(WORKSPACE_IDENTITY_PATH, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal,
        headers: { accept: "application/json" },
      });
      if (response.status === 401) {
        if (!signal.aborted)
          setAccess({
            status: "unauthenticated",
            authenticated: false,
            context: null,
          });
        return;
      }
      if (!response.ok) throw new Error("workspace_read_rejected");
      const identity = parseWorkspaceChoices(await response.json());
      if (!identity) throw new Error("workspace_shape_invalid");
      const directory = await readSalesXrayWorkspaces(signal);
      if (signal.aborted) return;
      setAccess({
        status:
          directory.selected_tenant_id !== null
            ? "ready"
            : directory.workspaces.length
              ? "chooser"
              : "empty",
        authenticated: true,
        workspaces: directory.workspaces,
        context:
          directory.selected_tenant_id !== null
            ? {
                personId: identity.person_id,
                sessionId: identity.session_id,
                tenantId: directory.selected_tenant_id,
              }
            : null,
      });
    })().catch(() => {
      if (!signal.aborted)
        setAccess({
          status: "unavailable",
          authenticated: null,
          context: null,
        });
    });
    return () => controller.abort();
  }, [attempt]);

  if (!access || access.status === "unavailable")
    return (
      <PurchaseShell>
        <p role="status">
          {access
            ? "Workspace access could not be checked. Try again in a moment."
            : "Checking your account…"}
        </p>
        {access && (
          <button type="button" className={styles.secondaryBtn} onClick={retry}>
            <RefreshCw size={13} aria-hidden="true" />
            Try again
          </button>
        )}
      </PurchaseShell>
    );
  return (
    <WorkspaceAccessProvider value={{ ...access, retry }}>
      {children}
      <ConsentRenewal />
      <PhoneOnboarding />
    </WorkspaceAccessProvider>
  );
}

/**
 * Checks the session once per full-page load (layout mount).
 * Pages that live inside the Lightbox shell get StandaloneStudio;
 * plans confirms the same identity inside its focused purchase shell;
 * other pages (login, auth, review fixtures) receive their children directly.
 */
export function AppSession({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const purchase = PURCHASE_ROUTES.has(pathname?.replace(/\/$/, "") ?? "");
  const shell = isShellRoute(pathname);
  const inApp = shell || purchase;
  // Sign-in, sign-out and other pages outside the app: the frame this tab
  // last confirmed is forgotten, so no next person meets it (last-access.ts).
  useEffect(() => {
    if (!inApp) forgetAccess();
  }, [inApp]);
  if (purchase) {
    return <PurchaseSession>{children}</PurchaseSession>;
  }
  if (shell) {
    return (
      <StandaloneStudio>
        {children}
        {/* Inside the frame, once signed in: an empty workspace while another holds her leads offers the switch (24 Oct 2026). */}
        <WorkspaceLeadsPrompt />
      </StandaloneStudio>
    );
  }
  return <>{children}</>;
}
