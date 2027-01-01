"use client";

import { usePendingLogout, finishLogout } from "./company-signout";
import { requestSalesXrayLogout } from "./account-navigation";
import { useCompanyOnline } from "./company-online";
import { CompanyFrame } from "./company-door";
import door from "./company-door.module.css";
import { useInApp } from "./in-app-client";
import { InvitationLanding } from "./company-store";
import { useCompanyApp } from "./company-app";
import { companyRoute, CompanyRedirect } from "./company-access";
import { RefreshCw } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { callIdFromPath, storyIdFromPath } from "./analysis-routes";
import { forgetAccess } from "./last-access";
import { ConsentRenewal } from "./consent-renewal";
import { PhoneOnboarding } from "./leads/phone-onboarding";
import { UUID_RE } from "./uuid";
import { PurchaseShell } from "./plans/purchase-shell";
import styles from "./plans/plans.module.css";
import { readSalesXrayWorkspaces } from "./sales-xray-workspaces";
import { parseWorkspaceChoices, StandaloneStudio } from "./standalone-studio";
import { WorkspaceLeadsPrompt } from "./workspace-leads-prompt";
import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "./workspace-access";

const SHELL_ROUTES = new Set([
  "/",
  "/dashboard",
  "/help/your-data",
  "/calls",
  "/prospects",
  "/account",
  "/organisation",
  "/organisation/invites",
  // The company view for owners and admins (AUT-1798).
  "/organisation/insights",
  // The team's day, for whoever leads it (23 Dec 2026).
  "/organisation/team",
  // Lead stages on their own page: without it a computer's side list asked
  // the owner to sign in.
  "/organisation/stages",
  "/analysis",
  "/analysis/new",
  "/analysis/calls",
  // The sample report Home links to: without it a computer's side list lost
  // Leads, Tasks and the company's name (24 Dec 2026).
  "/analysis/sample",
  // Coaching keeps the signed-in session across navigation, so it opens
  // without re-checking the account (AUT-1678).
  "/coaching",
  // Sales Xray CRM: the seller's lead desk (owner order 16 Oct 2026).
  "/leads",
  // Notes, all written on the seller's leads (owner, 25 Oct 2026).
  "/leads/notes",
  // Archived and the Bin, each with Restore (owner's M3-A, 17 Nov 2026).
  "/leads/shelf",
  // Older, in the New layout's list; without it the page never got its
  // workspace and stayed a skeleton (23 Dec 2026).
  "/leads/older",
  // An owner alert's list and the day's summary (competitor teardown 19 and
  // 20, 1 Nov 2026); without them they stayed a skeleton, as Performance did.
  "/leads/alerts",
  // Money to collect: who still has to pay (26 Dec 2026).
  "/leads/money",
  "/leads/summary",
  // Chats: WhatsApp, Messenger and Instagram in one inbox (owner, 20 Oct 2026).
  "/chats",
  // Settings and each of its sections (owner, 20 Oct 2026).
  "/settings",
  // Reports: every kind of report in one place (owner, 25 Oct 2026).
  "/reports",
  // Revenue leakage, for people who see the team (owner, 23 Dec 2026).
  "/reports/leakage",
  // Meta and Google side by side, and whether they hear us (26 Dec 2026).
  "/reports/campaigns",
  "/reports/campaigns/tracking",
  // Performance: each seller's calls, talk time and breaks (Leads section 6;
  // without it the page never got its workspace and stayed a skeleton).
  "/performance",
  // My Growth: Analytics, then Coaching (Dipak's tab bar, 31 Oct 2026).
  "/growth",
  // Ask Dipak: his library, with your saved lessons and Next-call missions
  // (Dipak's spec, 13 Nov 2026); without it the page stayed its outline.
  "/ask-dipak",
  // Outreach: every message sent to leads, by whom (v1.95, 22 Nov 2026).
  "/outreach",
]);

export function isShellRoute(pathname: string | null) {
  if (!pathname) return false;
  // Static exports use trailing slashes for the same application pages.
  const route = pathname.replace(/\/$/, "") || "/";
  const prospectId = route.match(/^\/prospects\/([^/]+)$/)?.[1];
  const personId = route.match(/^\/organisation\/people\/([^/]+)$/)?.[1];
  return (
    SHELL_ROUTES.has(route) ||
    // A section (/settings/team) or a group's page (/settings/group/leads):
    // both inside the signed-in frame (v1.94, owner 22 Nov 2026: the group
    // page showed the signed-out shell, Home / New / Sign in). An app in
    // Connected apps has its own screens (/settings/apps/whatsapp/replies).
    /^\/settings(\/[a-z-]+){1,3}$/.test(route) ||
    callIdFromPath(route) !== null ||
    storyIdFromPath(route) !== null ||
    (prospectId !== undefined && UUID_RE.test(prospectId)) ||
    (personId !== undefined && UUID_RE.test(personId))
  );
}

// The payment page sends the buyer back to /account/billing/return: it needs the
// signed-in identity too, or a paid buyer reads "Sign in to see this order".
const PURCHASE_ROUTES = new Set(["/plans", "/account/billing/return"]);

/** Confirm the same AC identity/directory without mounting the app frame. */
function PurchaseSession({ children }: { children: ReactNode }) {
  const [attempt, setAttempt] = useState(0);
  const [access, setAccess] = useState<Omit<
    WorkspaceAccessValue,
    "retry"
  > | null>(null);
  const retry = () => {
    setAccess(null);
    setAttempt((value) => value + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const response = await fetch("/v1/me/workspaces", {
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
          <button
            data-sx-feature="app_session_purchase_try_again"
            type="button"
            className={styles.secondaryBtn}
            onClick={retry}
          >
            <RefreshCw size={13} aria-hidden="true" />
            Try again
          </button>
        )}
      </PurchaseShell>
    );
  if (access.status === "empty" || access.status === "chooser")
    return <CompanyRedirect />;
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
function FinishSignOut() {
  const online = useCompanyOnline();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!online) return;
    let current = true;
    void requestSalesXrayLogout(null, false, true).then(
      () => {
        if (current) finishLogout();
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [online, attempt]);
  return (
    <CompanyFrame title="Signed out on this device">
      <div className={door.body}>
        <p role="status">
          {!online
            ? "Reconnect to finish signing out before using another account."
            : failed
              ? "We couldn’t confirm sign out."
              : "Finishing sign out…"}
        </p>
        {failed && online && (
          <button
            className={door.primary}
            type="button"
            data-sx-feature="company_logout_retry"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </button>
        )}
      </div>
    </CompanyFrame>
  );
}

export function AppSession({
  children,
  companyOnServer = false,
}: {
  children: ReactNode;
  companyOnServer?: boolean;
}) {
  const signingOut = usePendingLogout();
  const inAppPhone = useInApp();
  const company = useCompanyApp();
  useEffect(() => {
    const root = document.documentElement;
    if (company) root.setAttribute("data-sx-company-ready", "");
    root.removeAttribute("data-sx-wait-logout");
    const hide = () => {
      root.removeAttribute("data-sx-company-ready");
      root.setAttribute("data-sx-wait-logout", "");
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      root.removeAttribute("data-sx-company-ready");
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [company]);
  const pathname = usePathname();
  const inApp =
    isShellRoute(pathname) ||
    PURCHASE_ROUTES.has(pathname?.replace(/\/$/, "") ?? "");
  // Sign-in, sign-out and other pages outside the app: the frame this tab
  // last confirmed is forgotten, so no next person meets it (last-access.ts).
  useEffect(() => {
    if (!inApp) forgetAccess();
  }, [inApp]);
  if (signingOut) return <FinishSignOut />;
  if (companyOnServer && !company)
    return <p role="status">Opening Sales XRay…</p>;
  if (company) {
    const route = pathname?.replace(/\/$/, "") || "/";
    if (
      [
        "/auth/complete",
        "/privacy",
        "/terms",
        "/data-deletion",
        "/contact",
      ].includes(route)
    )
      return <>{children}</>;
    if (route === "/account-closed")
      return (
        <CompanyFrame title="Your account is closed">
          <div className={door.body}>
            <p>
              You’re signed out on every device. Your deletion request has been
              received. Your company keeps calls on its leads.
            </p>
            <a
              className={door.quiet}
              data-sx-feature="company_deletion_details"
              href="/data-deletion"
            >
              How deletion works
            </a>
            <a
              className={door.quiet}
              data-sx-feature="company_deletion_sign_in"
              href="/login"
            >
              Back to sign in
            </a>
          </div>
        </CompanyFrame>
      );
    const permitted =
      route !== "/" &&
      route !== "/organisation/invites" &&
      (isShellRoute(route) || route === "/review") &&
      companyRoute(route);
    return (
      <StandaloneStudio>
        {permitted ? children : <CompanyRedirect />}
      </StandaloneStudio>
    );
  }
  if (inAppPhone && /^\/welcome(?:\/|$)/.test(pathname ?? ""))
    return <CompanyRedirect />;
  if (PURCHASE_ROUTES.has(pathname?.replace(/\/$/, "") ?? "")) {
    return <PurchaseSession>{children}</PurchaseSession>;
  }
  if (pathname?.replace(/\/$/, "") === "/organisation/invites")
    return (
      <InvitationLanding>
        <StandaloneStudio>
          {children}
          <WorkspaceLeadsPrompt />
        </StandaloneStudio>
      </InvitationLanding>
    );
  if (isShellRoute(pathname)) {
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
