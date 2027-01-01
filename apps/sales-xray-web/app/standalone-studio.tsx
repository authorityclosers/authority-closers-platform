"use client";
import { ConnectCompany, HELP_PATH } from "./company-connect";
import { useInApp } from "./in-app-client";
import { isCompanyApp, useCompanyApp } from "./company-app";
import {
  CompanyRedirect,
  companyRoute,
  AccessMessage,
  CompanyChoices,
  InvitationChoices,
  companyEntry,
  inviteFromPath,
  checkInvitationsAfterSignIn,
  needsInvitationCheck,
  checkedInvitations,
} from "./company-access";

import { companyScreen, CompanyArea } from "./company-areas";
import { callIdFromPath } from "./analysis-routes";
import { ArrowRight, RefreshCw, ShieldCheck } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";

import { FeatureLoading } from "./feature-loading";
import { AccountNavigation } from "./account-navigation";
import { readAccountProfileEligibility } from "./account-profile-client";
import { AcquisitionShell } from "./acquisition-shell";
import { ConsentRenewal } from "./consent-renewal";
import { DoorCover, DoorGround } from "./door/door-frame";
import {
  DOOR_ATTRIBUTE,
  doorFirst,
  openSignedOut,
  rememberDoor,
} from "./door/door-mark";
import { CaptureSetupGate } from "./capture-setup/capture-setup-gate";
import { PermissionsGate } from "./capture-setup/permissions-gate";
import { PhoneOnboarding } from "./leads/phone-onboarding";
import { PersistentShell } from "./shell/lightbox-shell";
import { WriteSync } from "./sync/write-sync";
import { StuckWatch } from "./shell/stuck-watch";
import { useTheme } from "./lightbox/theme-provider";
import { PageSkeleton } from "./shell/page-skeleton";
import { RouteLoading, routeLoadingKind } from "./shell/route-loading";
import {
  allowEarlyConversationReads,
  dropEarlyReads,
  earlyFetch,
} from "./early-reads";
import { telemetry } from "./telemetry";
import { useInitialSession } from "./initial-session";
import type { InitialSession } from "./server-reads";
import { ConnectionNotice, retryDelay } from "./connection-notice";
import {
  LAST_ACCESS_KEY,
  keptAccess,
  openingAccess,
  openingAnswered,
  rememberAccess,
} from "./last-access";
import { forgetPerson } from "./shell/forget-device";
import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "./workspace-access";
import {
  PendingAnalysisProvider,
  usePendingAnalysis,
} from "./pending-analysis";
import { useProcessingReview } from "./processing-review-port";
import {
  parseSalesXrayWorkspaces,
  readSalesXrayWorkspaces,
  type SalesXrayWorkspace,
} from "./sales-xray-workspaces";
import { WorkspaceNoAccess } from "./workspace-no-access";
import { dismissNotice, notify, type Notice } from "./notice-center";
import { announceWorkspaceChange } from "./workspace-change";
import {
  leftWorkspace,
  leftWorkspaceTitle,
  onWorkspaceLeft,
  type LeftWorkspace,
} from "./workspace-left";
import { FirstCallGuide } from "./guide-host";
import { mayOpenFirstRun, settleFreshSignIn } from "./welcome/setup-state";

const loadingOptions = { loading: FeatureLoading };

const CallStudio = dynamic(
  () => import("./call-studio").then((module) => module.CallStudio),
  { ...loadingOptions },
);
const AccountAuth = dynamic(
  () => import("./account-auth").then((module) => module.AccountAuth),
  {
    loading: () =>
      isCompanyApp() ? <p role="status">Opening sign-in…</p> : <DoorGround />,
  },
);
const AccountProfile = dynamic(
  () => import("./account-profile").then((module) => module.AccountProfile),
  { ...loadingOptions },
);
const SalesXrayFixturePreview = dynamic(
  () =>
    import("./sales-xray-fixture-preview").then(
      (module) => module.SalesXrayFixturePreview,
    ),
  { ...loadingOptions },
);

// Each page's own outline, shown while the session is checked, loads on
// its own page only. Imported directly, they put every page's styles and
// Home's whole body in front of every first paint (Leads cold load, owner
// bug #67). The page being opened still draws its outline on the server.
const DashboardSkeleton = dynamic(() =>
  import("./dashboard/dashboard-skeleton").then(
    (module) => module.DashboardSkeleton,
  ),
);
const NewAnalysisSkeletonContent = dynamic(() =>
  import("./analysis/new/new-analysis-skeleton").then(
    (module) => module.NewAnalysisSkeletonContent,
  ),
);
const CallOpeningSkeletonContent = dynamic(() =>
  import("./shell/call-opening-skeleton").then(
    (module) => module.CallOpeningSkeletonContent,
  ),
);
const CallsSkeleton = dynamic(() =>
  import("./report-library/reports-skeleton").then(
    (module) => module.ReportsSkeleton,
  ),
);
const OrganisationPageSkeleton = dynamic(() =>
  import("./organisation/organisation-skeleton").then(
    (module) => module.OrganisationPageSkeleton,
  ),
);
const CoachingSkeleton = dynamic(() =>
  import("./coaching/coaching-skeleton").then(
    (module) => module.CoachingSkeleton,
  ),
);
const PersonSkeleton = dynamic(() =>
  import("./organisation/people/person-skeleton").then(
    (module) => module.PersonSkeleton,
  ),
);
const InvitesSkeleton = dynamic(() =>
  import("./organisation/invites/invites-skeleton").then(
    (module) => module.InvitesSkeleton,
  ),
);
const InsightsSkeleton = dynamic(() =>
  import("./organisation/insights/insights-skeleton").then(
    (module) => module.InsightsSkeleton,
  ),
);
const SettingsSkeleton = dynamic(() =>
  import("./settings/settings-skeleton").then(
    (module) => module.SettingsSkeleton,
  ),
);

type Workspace = Readonly<{
  tenant_id: string;
  name: string;
}>;

type IdentityWorkspaceChoices = Readonly<{
  person_id: string;
  session_id: string;
  selected_tenant_id: string | null;
  workspaces: readonly Workspace[];
}>;

export type WorkspaceChoices = IdentityWorkspaceChoices &
  Readonly<{
    companiesOnly?: boolean;
    salesXrayWorkspaces?: readonly SalesXrayWorkspace[];
  }>;

type ViewState =
  | { kind: "loading" }
  | { kind: "unauthenticated" }
  | { kind: "ready"; choices: WorkspaceChoices }
  | { kind: "empty"; choices: WorkspaceChoices }
  | { kind: "unavailable"; message: string }
  | {
      kind: "chooser" | "selecting";
      choices: WorkspaceChoices;
      selectedTenantId?: string;
      error?: string;
    };

/** The server answered, and its answer was no (a 4xx, or a reply of the wrong
 *  shape): a kept frame must not stand in for it (lane P follow-up, 23 Nov
 *  2026). Only a check that got no answer (a dropped line, a 5xx) keeps the
 *  frame this tab last confirmed. */
class WorkspaceRefused extends Error {}

function refusedOrDown(response: Response, code: string): Error {
  return response.status >= 500 ? new Error(code) : new WorkspaceRefused(code);
}

const GENERIC_LOAD_ERROR =
  "Workspace access could not be checked. Try again in a moment.";
const GENERIC_SELECTION_ERROR =
  "That workspace could not be selected. Choose another workspace or try again.";

const shellStyle: CSSProperties = {
  minHeight: "100vh",
  display: "grid",
  placeItems: "center",
  padding: "32px 20px",
  background: "var(--canvas)",
};
const cardStyle: CSSProperties = {
  width: "min(100%, 520px)",
  padding: "28px 30px",
  border: "1px solid var(--lx-line, var(--border))",
  borderRadius: 20,
  background: "var(--lx-surface, var(--surface))",
  boxShadow: "var(--lx-shadow-2, var(--shadow))",
  animation: "gate-in 320ms cubic-bezier(0.2, 0.7, 0.2, 1) both",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Keep the chooser boundary strict: every identity value comes from the API. */
export function parseWorkspaceChoices(
  value: unknown,
): IdentityWorkspaceChoices | null {
  if (!isRecord(value)) return null;
  const keys = ["person_id", "session_id", "selected_tenant_id", "workspaces"];
  if (Object.keys(value).some((key) => !keys.includes(key))) return null;
  if (!nonEmptyString(value.person_id) || !nonEmptyString(value.session_id))
    return null;
  if (
    value.selected_tenant_id !== null &&
    !nonEmptyString(value.selected_tenant_id)
  )
    return null;
  if (!Array.isArray(value.workspaces)) return null;
  const workspaces: Workspace[] = [];
  const ids = new Set<string>();
  for (const item of value.workspaces) {
    if (!isRecord(item)) return null;
    const itemKeys = ["tenant_id", "name"];
    if (Object.keys(item).some((key) => !itemKeys.includes(key))) return null;
    if (!nonEmptyString(item.tenant_id) || !nonEmptyString(item.name))
      return null;
    if (ids.has(item.tenant_id)) return null;
    ids.add(item.tenant_id);
    workspaces.push({ tenant_id: item.tenant_id, name: item.name });
  }
  if (value.selected_tenant_id !== null && !ids.has(value.selected_tenant_id))
    return null;
  return {
    person_id: value.person_id,
    session_id: value.session_id,
    selected_tenant_id: value.selected_tenant_id,
    workspaces,
  };
}

/** The account as read, and a workspace the person has just left. */
type Entry = Awaited<ReturnType<typeof companyEntry>>;
type ReadChoices = WorkspaceChoices &
  Readonly<{ left?: LeftWorkspace | null; entry?: Entry }>;

async function readWorkspaceChoices(
  signal: AbortSignal,
  standalone: boolean,
): Promise<ReadChoices | null> {
  // On a full load both reads were started by the page's early reads, so
  // reading them in turn costs no extra round trip.
  const response = await earlyFetch("/v1/me/workspaces", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json" },
  });
  if (response.status === 401) {
    // Signed out: nothing read early for this page is current (a sign-in on
    // the page would otherwise meet the signed-out answers).
    dropEarlyReads();
    allowEarlyConversationReads(false);
    return null;
  }
  if (!response.ok) throw refusedOrDown(response, "workspace_read_rejected");
  // The session still named a workspace the person is no longer in: the
  // server answered without it, and names it.
  const left = leftWorkspace(response);
  const choices = parseWorkspaceChoices(await response.json());
  if (!choices) throw new WorkspaceRefused("workspace_shape_invalid");
  // Academy embeds retain their existing identity/chooser contract.
  if (!standalone) return { ...choices, left };
  // The legacy endpoint confirms session identity only. Sales Xray choices
  // and selection come exclusively from its own directory.
  const company = isCompanyApp();
  const [directory, entry] = await Promise.all([
    readSalesXrayWorkspaces(signal),
    company
      ? companyEntry(
          signal,
          !choices.selected_tenant_id ||
            window.location.pathname.replace(/\/$/, "") ===
              "/organisation/invites" ||
            needsInvitationCheck(),
        )
      : undefined,
  ]);
  // Personal, or after leaving a workspace the only one still open.
  const landing =
    company || directory.companiesOnly
      ? directory.workspaces.length === 1
        ? directory.workspaces[0]
        : undefined
      : (directory.workspaces.find((item) => item.kind === "personal") ??
        (left && directory.workspaces.length === 1
          ? directory.workspaces[0]
          : undefined));
  let selected = directory.selected_tenant_id;
  if (selected === null && landing) {
    // Reads started before a workspace was chosen must not be used.
    dropEarlyReads();
    await selectWorkspace(landing.tenant_id, signal);
    selected = landing.tenant_id;
  }
  return {
    person_id: choices.person_id,
    session_id: choices.session_id,
    ...directory,
    entry,
    salesXrayWorkspaces: directory.workspaces,
    selected_tenant_id: selected,
    left,
  };
}

const noChanges = () => () => {};

/** Their role in the workspace they are in, where the directory said it. */
const roleIn = (choices: WorkspaceChoices): string | undefined =>
  choices.salesXrayWorkspaces?.find(
    (item) => item.tenant_id === choices.selected_tenant_id,
  )?.role ?? undefined;

/** The same person, in the same session and workspace, with the same role. */
function sameAccess(a: WorkspaceChoices, b: WorkspaceChoices): boolean {
  return (
    a.person_id === b.person_id &&
    a.session_id === b.session_id &&
    a.selected_tenant_id === b.selected_tenant_id &&
    // Not said by one of them: nothing to compare (their answers are kept
    // apart all the same, identityOf).
    (roleIn(a) ?? roleIn(b)) === (roleIn(b) ?? roleIn(a))
  );
}

/** The corner note once the person has left a workspace: where they are now. */
function leftNotice(left: LeftWorkspace, choices: WorkspaceChoices): Notice {
  const landed = choices.workspaces.find(
    (item) => item.tenant_id === choices.selected_tenant_id,
  );
  const message = landed
    ? `You're in ${landed.name} now.`
    : choices.workspaces.length
      ? isCompanyApp()
        ? "Choose a company to carry on."
        : "Pick a workspace to carry on."
      : null;
  return {
    id: "workspace-left",
    tone: "info",
    title: leftWorkspaceTitle(left),
    ...(message ? { message } : {}),
  };
}

/**
 * The session the server read for this page (dev), in the same shape as the
 * browser's own check; null unless it names a selected workspace.
 */
export function seededChoices(
  initial: InitialSession | null | undefined,
): WorkspaceChoices | null {
  if (!initial) return null;
  const identity = parseWorkspaceChoices(initial.identity);
  const directory = parseSalesXrayWorkspaces(initial.directory);
  if (!identity || !directory || directory.selected_tenant_id === null)
    return null;
  return {
    person_id: identity.person_id,
    session_id: identity.session_id,
    ...directory,
    salesXrayWorkspaces: directory.workspaces,
    selected_tenant_id: directory.selected_tenant_id,
  };
}

async function selectWorkspace(tenantId: string, signal: AbortSignal) {
  const response = await fetch("/v1/context", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ tenant_id: tenantId }),
  });
  if (!response.ok)
    throw refusedOrDown(response, "workspace_selection_rejected");
  const body: unknown = await response.json();
  if (!isRecord(body) || body.tenant_id !== tenantId)
    throw new WorkspaceRefused("workspace_selection_mismatch");
}

/** Standalone app pages share one persistent frame; embeds keep their own. */
function AppFrame({
  embedded,
  children,
}: {
  embedded: boolean;
  children: ReactNode;
}) {
  const company = useCompanyApp();
  return embedded ? (
    children
  ) : (
    <>
      <PersistentShell>{children}</PersistentShell>
      {!company && <FirstCallGuide />}
      {!company && <ConsentRenewal />}
      <PermissionsGate />
      <CaptureSetupGate />
      <PhoneOnboarding />
      <WriteSync />
      <StuckWatch />
    </>
  );
}

export function StandaloneStudio({
  children = <CallStudio />,
  variant = "standalone",
  openingExistingCall = false,
}: {
  children?: ReactNode;
  variant?: "standalone" | "embedded";
  openingExistingCall?: boolean;
}) {
  return (
    <PendingAnalysisProvider>
      <StandaloneStudioView
        variant={variant}
        openingExistingCall={openingExistingCall}
      >
        {children}
      </StandaloneStudioView>
    </PendingAnalysisProvider>
  );
}

function StandaloneStudioView({
  children = <CallStudio />,
  variant = "standalone",
  openingExistingCall = false,
}: {
  children?: ReactNode;
  variant?: "standalone" | "embedded";
  openingExistingCall?: boolean;
}) {
  const embedded = variant === "embedded";
  const inApp = useInApp();
  const phone = useCompanyApp();
  const company = phone && !embedded;
  const [entry, setEntry] = useState<Entry | null>(null);
  const Main = embedded ? "div" : "main";
  // The phone apps' addresses end in a slash ("/dashboard/").
  const pathname = (usePathname() ?? "/").replace(/(.)\/$/, "$1");
  // Sign-in, choosing a workspace: the app's theme, like every screen (24 Oct 2026).
  const theme = useTheme();
  const activeFor = (
    path: string,
  ):
    | "dashboard"
    | "analyse"
    | "calls"
    | "account"
    | "organisation"
    | "insights" => {
    if (path === "/dashboard") return "dashboard";
    if (path === "/organisation/insights") return "insights";
    if (path === "/organisation" || path.startsWith("/organisation/"))
      return "organisation";
    if (
      path === "/calls" ||
      path === "/analysis" ||
      path === "/analysis/calls" ||
      callIdFromPath(path) !== null
    )
      return "calls";
    if (
      path === "/account" ||
      path === "/settings" ||
      path.startsWith("/settings/")
    )
      return "account";
    return "analyse";
  };
  const skeletonVariant = (
    path: string,
  ): "dashboard" | "list" | "account" | "studio" | "report" => {
    if (path === "/dashboard") return "dashboard";
    // A saved call opens as its Report.
    if (callIdFromPath(path) !== null) return "report";
    if (path === "/account") return "account";
    if (path === "/prospects") return "list";
    return "studio";
  };
  // New analysis and a saved call: the studio's own outline in its shell.
  // The sample report waits in a report's own outline too.
  const callPath =
    openingExistingCall ||
    callIdFromPath(pathname) !== null ||
    pathname === "/analysis/sample";
  const studioPath =
    !callPath && (pathname === "/" || pathname === "/analysis/new");
  const callsPath =
    pathname === "/calls" ||
    pathname === "/analysis" ||
    pathname === "/analysis/calls";
  // Leads, Growth, Ask Dipak and Chats open with the outline they have
  // everywhere else, its frame included.
  const routeOutline =
    !embedded &&
    ["leads", "growth", "ask", "chats", "story"].includes(
      routeLoadingKind(pathname),
    );
  const [attempt, setAttempt] = useState(0);
  // Moves only when a workspace switch lands in place: the app frame's key
  // (the first load keeps one frame from its outline to the page).
  const [frameRound, setFrameRound] = useState(0);
  // Failed access checks in a row, for the corner notice's retry pace.
  const [failures, setFailures] = useState(0);
  // Quiet re-checks behind a kept frame: 5, 10, 20, then every 30 s.
  const [quietAttempt, setQuietAttempt] = useState(0);
  const quietRetry = useRef(0);
  const quietTimer = useRef<number | undefined>(undefined);
  const review = useProcessingReview(null);
  // A server-read session (dev) starts the page ready; the browser's check
  // below still runs and confirms it, so the page never trusts it alone.
  // The server's session for a server-rendered page (dev), never for embeds.
  const initialSession = useInitialSession(
    embedded || company ? null : pathname,
  );
  const [checked, setView] = useState<ViewState>(() => {
    const seeded = seededChoices(initialSession);
    return seeded ? { kind: "ready", choices: seeded } : { kind: "loading" };
  });
  // Whether the server has said in this start who is here: chats, notes, call
  // reports and the team show nothing kept before that (last-answer.ts).
  const [confirmed, setConfirmed] = useState(checked.kind === "ready");
  // The app opens on what this device last confirmed, and the check below
  // runs behind it: what each screen kept shows at once, not after a round
  // trip (the server's own page can't know it, so it shows after hydrating).
  const opening = useSyncExternalStore(
    noChanges,
    () =>
      embedded || review.readOnly !== false || review.fixtureRequested
        ? null
        : openingAccess<WorkspaceChoices>(),
    () => null,
  );
  const view = useMemo<ViewState>(
    () =>
      checked.kind === "loading" && opening
        ? { kind: "ready", choices: opening }
        : checked,
    [checked, opening],
  );
  // What the frame shows now, for a failed check to keep (read in its callback).
  const viewKind = useRef(view.kind);
  // Who and which workspace it shows, for a later check to compare with.
  const onScreen = useRef<WorkspaceChoices | null>(null);
  useEffect(() => {
    viewKind.current = view.kind;
    onScreen.current = view.kind === "ready" ? view.choices : null;
  }, [view]);
  const [authRequested, setAuthRequested] = useState(false);
  // This device's last answer was "signed out": the sign-in page shows while
  // the server is asked again, not a signed-in page's outline.
  const signedOutHere = useSyncExternalStore(
    noChanges,
    () => !embedded && review.readOnly === false && doorFirst(),
    () => false,
  );
  const [dismissedAuthIntentId, setDismissedAuthIntentId] = useState<
    string | null
  >(null);
  const [gateIntentId, setGateIntentId] = useState<string | null>(null);
  const [eligibleReceipt, setEligibleReceipt] = useState<string | null>(null);
  const eligibleReceiptRef = useRef<string | null>(null);
  const gateIntentRef = useRef<string | null>(null);
  const generation = useRef(0);
  const activeController = useRef<AbortController | null>(null);
  const pending = usePendingAnalysis();
  const observeAccount = pending?.observeAccount;

  useEffect(() => {
    // The development review port confirms its local bridge before any
    // account read. Production returns false synchronously and uses the normal
    // server-confirmed workspace path.
    if (review.readOnly === null) return;
    if (review.fixtureRequested) return;
    const controller = new AbortController();
    const requestGeneration = ++generation.current;
    activeController.current?.abort();
    activeController.current = controller;
    void readWorkspaceChoices(controller.signal, !embedded)
      .then((read) => {
        if (
          controller.signal.aborted ||
          generation.current !== requestGeneration
        )
          return;
        setFailures(0);
        quietRetry.current = 0;
        // What the app opened on or shows, now that the check has answered.
        const opened = embedded
          ? null
          : (openingAccess<WorkspaceChoices>() ?? onScreen.current);
        openingAnswered();
        if (read === null) {
          void forgetPerson();
          // Signed out, yet the app opened on what it kept: every screen
          // starts again without it.
          if (opened) setFrameRound((round) => round + 1);
          observeAccount?.(null);
          if (!embedded) rememberDoor("out");
          setView({ kind: "unauthenticated" });
          return;
        }
        const { left, entry, ...choices } = read;
        if (entry) checkedInvitations();
        setEntry(entry ?? null);
        if (!embedded) rememberDoor("in");
        observeAccount?.({
          personId: choices.person_id,
          sessionId: choices.session_id,
        });
        if (left) {
          // Every screen starts again where the person landed, and the
          // corner says so once.
          announceWorkspaceChange("arrived");
          setFrameRound((round) => round + 1);
          notify(leftNotice(left, choices));
        } else if (opened && !sameAccess(opened, choices)) {
          // Another person, session or workspace than the app opened on:
          // every screen starts again for the one confirmed. A switch that
          // seemed to fail has only lost its answer.
          dismissNotice("workspace-switch");
          announceWorkspaceChange("arrived");
          setFrameRound((round) => round + 1);
        }
        setConfirmed(true);
        if (choices.selected_tenant_id !== null) {
          if (!embedded) rememberAccess(choices);
          setView({ kind: "ready", choices });
          return;
        }
        // No workspace chosen: the next start waits for the check, and what
        // was kept for the last one is no longer theirs.
        void forgetPerson();
        setView(
          choices.workspaces.length
            ? { kind: "chooser", choices }
            : { kind: "empty", choices },
        );
      })
      .catch((problem: unknown) => {
        if (
          !controller.signal.aborted &&
          generation.current === requestGeneration
        ) {
          setFailures((count) => count + 1);
          // A definite no is never covered by a kept frame.
          if (problem instanceof WorkspaceRefused) {
            void forgetPerson();
            setView({ kind: "unavailable", message: GENERIC_LOAD_ERROR });
            return;
          }
          // The server didn't answer (a 502, a dropped line): keep the frame
          // already up, or the one this tab last confirmed, and check again
          // quietly; the page's own reads say what didn't load (v1.96 device
          // polish, lane P: Leads swapped to the waiting shell on a 502).
          const kept =
            embedded || isCompanyApp() ? null : keptAccess<WorkspaceChoices>();
          const shown = viewKind.current === "ready";
          if (!shown && !kept) {
            setView({ kind: "unavailable", message: GENERIC_LOAD_ERROR });
            return;
          }
          if (!shown && kept) setView({ kind: "ready", choices: kept });
          quietRetry.current += 1;
          window.clearTimeout(quietTimer.current);
          quietTimer.current = window.setTimeout(
            () => setQuietAttempt((value) => value + 1),
            retryDelay(quietRetry.current) * 1000,
          );
        }
      });
    return () => {
      controller.abort();
      if (activeController.current === controller)
        activeController.current = null;
      if (generation.current === requestGeneration) generation.current += 1;
    };
  }, [
    attempt,
    quietAttempt,
    embedded,
    observeAccount,
    review.fixtureRequested,
    review.readOnly,
  ]);

  useEffect(
    () => () => {
      generation.current += 1;
      activeController.current?.abort();
      window.clearTimeout(quietTimer.current);
    },
    [],
  );

  // An answer naming the workspace on screen (the person was removed, or the
  // organisation deleted) reads the account again, afresh: the person lands
  // on another workspace or the picker, never on "tenant context denied".
  const shownTenantId =
    view.kind === "ready" ? view.choices.selected_tenant_id : null;
  useEffect(() => {
    if (!shownTenantId) return;
    let heard = false;
    return onWorkspaceLeft((left) => {
      if (
        heard ||
        (left.tenantId !== shownTenantId && !(company && left.tenantId === ""))
      )
        return;
      if (company) {
        void forgetPerson();
        setView({ kind: "loading" });
      }
      heard = true;
      dropEarlyReads();
      setAttempt((value) => value + 1);
    });
  }, [shownTenantId, company]);

  async function chooseWorkspace(choices: WorkspaceChoices, tenantId: string) {
    if (view.kind !== "chooser" && !(company && view.kind === "ready")) return;
    if (!choices.workspaces.some((item) => item.tenant_id === tenantId)) return;
    const controller = new AbortController();
    const requestGeneration = ++generation.current;
    activeController.current?.abort();
    activeController.current = controller;
    setView({ kind: "selecting", choices, selectedTenantId: tenantId });
    // Reads started before a workspace was chosen must not be used.
    dropEarlyReads();
    try {
      await selectWorkspace(tenantId, controller.signal);
      if (controller.signal.aborted || generation.current !== requestGeneration)
        return;
      if (company) {
        rememberAccess({ ...choices, selected_tenant_id: tenantId });
        window.location.replace(new URL("/leads", window.location.origin).href);
        return;
      }
      setView({
        kind: "ready",
        choices: { ...choices, selected_tenant_id: tenantId },
      });
    } catch {
      if (
        !controller.signal.aborted &&
        generation.current === requestGeneration
      )
        setView({
          kind: "chooser",
          choices,
          error: GENERIC_SELECTION_ERROR,
        });
    } finally {
      if (activeController.current === controller)
        activeController.current = null;
    }
  }

  const retry = () => {
    // A check that failed keeps its notice until the read answers, so the
    // page is never left with only its skeleton while it tries again (the
    // test robot, 0320c84e, 2 Nov 2026).
    if (
      view.kind !== "unauthenticated" &&
      view.kind !== "ready" &&
      view.kind !== "unavailable"
    )
      setView({ kind: "loading" });
    setAttempt((value) => value + 1);
  };
  // A switch the server confirmed (owner bug #17): a new round of the app
  // frame, so every screen and what it held start again for the workspace,
  // and a directory read still on its way can no longer answer.
  const switched = (tenantId: string) => {
    setFrameRound((round) => round + 1);
    generation.current += 1;
    activeController.current?.abort();
    activeController.current = null;
    const listed = (choices: WorkspaceChoices) =>
      choices.salesXrayWorkspaces?.some(
        (item) => item.tenant_id === tenantId,
      ) === true;
    setView((current) =>
      current.kind === "ready" && listed(current.choices)
        ? {
            kind: "ready",
            choices: { ...current.choices, selected_tenant_id: tenantId },
          }
        : { kind: "loading" },
    );
    if (checked.kind === "ready" && listed(checked.choices)) return;
    // The start's own check was still out, or this one is on no list yet (just
    // joined): the account is read again, on the page's outline until then
    // unless what the app opened on names it (movedAccess).
    if (!opening || !listed(opening)) openingAnswered();
    setAttempt((value) => value + 1);
  };
  // One browser has one session: when another tab moves it to another company,
  // or somebody else signs in there, this tab follows. It would show that
  // company's leads under this one's name, and what is saved here would wait.
  useEffect(() => {
    if (embedded || view.kind !== "ready") return;
    const { person_id: person, selected_tenant_id: here } = view.choices;
    const moved = () => {
      const now = keptAccess<WorkspaceChoices>();
      if (!now?.selected_tenant_id) return;
      if (now.person_id !== person) {
        openingAnswered();
        setConfirmed(false);
        setView({ kind: "loading" });
        setFrameRound((round) => round + 1);
        setAttempt((value) => value + 1);
      } else if (now.selected_tenant_id !== here) {
        // The kept word may be an older one: the session says which.
        dropEarlyReads();
        setAttempt((value) => value + 1);
      }
    };
    const stored = (event: StorageEvent) => {
      if (event.key === LAST_ACCESS_KEY) moved();
    };
    // A tab that slept heard nothing.
    const back = () => {
      if (document.visibilityState === "visible") moved();
    };
    window.addEventListener("storage", stored);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("storage", stored);
      document.removeEventListener("visibilitychange", back);
    };
  });
  const selected = pending?.selection ?? null;
  // Signed out, the app is the one sign-in page (the owner, 26 Dec 2026), and
  // the address stays: signing in opens what they came for. Open as before: the
  // sample report, and choosing a call first (openSignedOut).
  // A person who went back to the call they chose keeps that call.
  const signInHere =
    review.readOnly === false && !review.fixtureRequested && !embedded;
  const wentBack =
    !!selected && !authRequested && dismissedAuthIntentId === selected.intentId;
  const door =
    signInHere &&
    !authRequested &&
    !selected &&
    !openSignedOut(pathname) &&
    (view.kind === "unauthenticated" ||
      (signedOutHere &&
        (view.kind === "loading" || view.kind === "unavailable")));
  const started = door || view.kind !== "loading" || review.readOnly !== false;
  useEffect(() => {
    if (started) document.documentElement.removeAttribute(DOOR_ATTRIBUTE);
  }, [started]);
  const accountChoices =
    view.kind === "ready" ||
    view.kind === "chooser" ||
    view.kind === "selecting" ||
    view.kind === "empty"
      ? view.choices
      : null;
  const identityKey = accountChoices
    ? JSON.stringify([accountChoices.person_id, accountChoices.session_id])
    : null;
  const selectedWorkspace = accountChoices?.salesXrayWorkspaces?.find(
    (item) => item.tenant_id === accountChoices.selected_tenant_id,
  );
  const salesXrayEnabled = selectedWorkspace?.sales_xray_enabled !== false;
  const eligibilityKey =
    review.readOnly === false &&
    !review.fixtureRequested &&
    selected &&
    salesXrayEnabled &&
    view.kind === "ready" &&
    view.choices.selected_tenant_id &&
    selected.boundContextKey ===
      JSON.stringify([
        view.choices.person_id,
        view.choices.session_id,
        view.choices.selected_tenant_id,
      ])
      ? JSON.stringify([
          selected.intentId,
          view.choices.person_id,
          view.choices.session_id,
          view.choices.selected_tenant_id,
        ])
      : null;
  const eligibleForSelection = Boolean(
    eligibilityKey && eligibleReceipt === eligibilityKey,
  );
  const openProfileGate = (intentId: string) => {
    gateIntentRef.current = intentId;
    setGateIntentId(intentId);
  };
  const requestAccountSignIn = () => {
    if (review.fixtureRequested || review.readOnly !== false) return;
    if (selected) openProfileGate(selected.intentId);
    setAuthRequested(true);
  };
  const requestAnalysisAccess = () => {
    if (review.fixtureRequested || review.readOnly !== false || !selected)
      return false;
    if (view.kind === "unauthenticated") {
      openProfileGate(selected.intentId);
      setAuthRequested(true);
      return false;
    }
    if (!salesXrayEnabled) return false;
    if (view.kind !== "ready") {
      if (accountChoices) openProfileGate(selected.intentId);
      return false;
    }
    if (eligibilityKey && eligibleReceiptRef.current === eligibilityKey)
      return true;
    openProfileGate(selected.intentId);
    return false;
  };
  // Conversation reads start early on later loads only where Sales Xray is
  // on for the selected workspace (fail closed everywhere else).
  const earlyConversation =
    view.kind === "ready" &&
    view.choices.selected_tenant_id !== null &&
    view.choices.salesXrayWorkspaces?.find(
      (item) => item.tenant_id === view.choices.selected_tenant_id,
    )?.sales_xray_enabled === true;
  // Again after a switch in place, which turned early reads off on the tap.
  const selectedTenantId =
    view.kind === "ready" ? view.choices.selected_tenant_id : null;
  useEffect(() => {
    if (view.kind === "loading") return;
    allowEarlyConversationReads(earlyConversation);
  }, [view.kind, earlyConversation, selectedTenantId]);
  // Telemetry events carry the signed-in session; the server checks it.
  const telemetrySession =
    view.kind === "ready" && view.choices.selected_tenant_id
      ? view.choices.session_id
      : null;
  useEffect(() => {
    telemetry.setSession(telemetrySession);
  }, [telemetrySession]);
  useEffect(() => {
    if (view.kind !== "ready" || !view.choices.selected_tenant_id) return;
    pending?.bindContext({
      personId: view.choices.person_id,
      sessionId: view.choices.session_id,
      tenantId: view.choices.selected_tenant_id,
    });
  }, [view, pending]);
  useEffect(() => {
    if (
      !eligibilityKey ||
      eligibleReceiptRef.current === eligibilityKey ||
      gateIntentId === selected?.intentId
    )
      return;
    const controller = new AbortController();
    const intentId = selected?.intentId;
    void readAccountProfileEligibility(controller.signal)
      .then((status) => {
        if (
          controller.signal.aborted ||
          status !== "eligible" ||
          gateIntentRef.current === intentId
        )
          return;
        eligibleReceiptRef.current = eligibilityKey;
        setEligibleReceipt(eligibilityKey);
      })
      .catch(() => {
        // A failed read never grants access. The explicit click opens recovery.
      });
    return () => controller.abort();
  }, [eligibilityKey, gateIntentId, selected?.intentId]);
  const accessValue: WorkspaceAccessValue = {
    issuedCompanyLogin: company && entry?.issued === true,
    status: view.kind,
    authenticated:
      view.kind === "chooser" ||
      view.kind === "selecting" ||
      view.kind === "ready" ||
      view.kind === "empty"
        ? true
        : view.kind === "unauthenticated"
          ? false
          : null,
    retry,
    confirmed,
    ...(view.kind === "ready" ? { switched } : {}),
    companiesOnly: company || accountChoices?.companiesOnly,
    workspaces: accountChoices?.salesXrayWorkspaces,
    ...(review.readOnly === false && !review.fixtureRequested
      ? { requestAccountSignIn, requestAnalysisAccess }
      : {}),
    context:
      view.kind === "ready" && view.choices.selected_tenant_id
        ? {
            personId: view.choices.person_id,
            sessionId: view.choices.session_id,
            tenantId: view.choices.selected_tenant_id,
            role: roleIn(view.choices),
          }
        : null,
  };
  // The help form brings its own header and is usable before choosing a
  // workspace, including in a phone's separate, signed-out website browser.
  if (!embedded && pathname === HELP_PATH)
    return (
      <WorkspaceAccessProvider value={accessValue}>
        {children}
      </WorkspaceAccessProvider>
    );
  if (
    !embedded &&
    !company &&
    accountChoices?.salesXrayWorkspaces?.every((w) => w.kind === "organisation")
  ) {
    if (view.kind === "empty") {
      if (pathname === "/organisation/invites")
        return <InvitationChoices phone={inApp} />;
      return <ConnectCompany phone={inApp} />;
    }
    if (
      accountChoices.companiesOnly &&
      (view.kind === "chooser" || view.kind === "selecting")
    )
      return (
        <CompanyChoices
          workspaces={accountChoices.salesXrayWorkspaces}
          entry={{ login: "", invites: [] }}
          select={(id) => chooseWorkspace(accountChoices, id)}
          disabled={view.kind === "selecting"}
          failed={view.kind === "chooser" && !!view.error}
        />
      );
  }
  if (company) {
    if (view.kind === "unauthenticated")
      return (
        <AccountAuth
          onAuthenticated={() => {
            checkInvitationsAfterSignIn();
            dropEarlyReads();
            setView({ kind: "loading" });
            setAttempt((value) => value + 1);
          }}
        />
      );
    if (view.kind === "loading")
      return <p role="status">Checking your company…</p>;
    if (view.kind === "unavailable" || !accountChoices || !entry)
      return (
        <AccessMessage title="We couldn’t check your company" retry={retry}>
          <p>Check your internet connection and try again.</p>
        </AccessMessage>
      );
    if (
      view.kind !== "ready" ||
      pathname === "/organisation/invites" ||
      entry.invites.length > 0
    ) {
      return (
        <CompanyChoices
          workspaces={accountChoices.salesXrayWorkspaces ?? []}
          entry={entry}
          asked={inviteFromPath()}
          select={(id) => chooseWorkspace(accountChoices, id)}
          disabled={view.kind === "selecting"}
          failed={view.kind === "chooser" && !!view.error}
        />
      );
    }
    if (
      !selectedWorkspace ||
      selectedWorkspace.kind !== "organisation" ||
      !salesXrayEnabled
    )
      return (
        <CompanyChoices
          ended
          workspaces={(accountChoices.salesXrayWorkspaces ?? []).filter(
            (item) => item.sales_xray_enabled,
          )}
          entry={entry}
          select={(id) => chooseWorkspace(accountChoices, id)}
        />
      );
    if (!companyRoute(pathname, entry.expanded)) return <CompanyRedirect />;
    return (
      <WorkspaceAccessProvider value={accessValue}>
        <CompanyArea.Provider
          value={entry.expanded ? null : companyScreen(pathname)}
        >
          <AppFrame key={frameRound} embedded={false}>
            {children}
          </AppFrame>
        </CompanyArea.Provider>
      </WorkspaceAccessProvider>
    );
  }
  if (
    review.fixtureRequested &&
    (!review.fixtureFrame ||
      review.fixtureFrame.kind === "processing" ||
      review.fixtureFrame.kind === "auth" ||
      review.fixtureFrame.id === "upload.selected")
  )
    return (
      <WorkspaceAccessProvider
        value={{
          status: "unauthenticated",
          authenticated: false,
          context: null,
          retry: () => {},
        }}
      >
        <SalesXrayFixturePreview
          frame={review.fixtureFrame}
          message={review.message}
        />
      </WorkspaceAccessProvider>
    );
  if (review.fixtureRequested)
    return (
      <WorkspaceAccessProvider
        value={{
          status: "unauthenticated",
          authenticated: false,
          context: null,
          retry: () => {},
        }}
      >
        {children}
      </WorkspaceAccessProvider>
    );
  if (
    door ||
    (review.readOnly === false &&
      view.kind === "unauthenticated" &&
      (authRequested || (selected && !wentBack)))
  ) {
    const enter = () => {
      setAuthRequested(false);
      setView({ kind: "loading" });
      // Nothing asked for while signed out may answer a page now.
      dropEarlyReads();
      setAttempt((value) => value + 1);
    };
    return (
      <WorkspaceAccessProvider value={accessValue}>
        <AccountAuth
          selectedFile={selected?.file ?? null}
          onBack={
            authRequested && !selected && openSignedOut(pathname)
              ? () => setAuthRequested(false)
              : undefined
          }
          onCancel={() => {
            setDismissedAuthIntentId(selected?.intentId ?? null);
            setAuthRequested(false);
          }}
          onAuthenticated={() => {
            if (selected) openProfileGate(selected.intentId);
            settleFreshSignIn(window.location.pathname);
            if (!mayOpenFirstRun()) return enter();
            // A first run opens at once, as it does from /login, not after a
            // moment of Home.
            const here = window.location.pathname + window.location.search;
            void import("./welcome/first-run")
              .then((module) => module.pageAfterSignIn(here))
              .catch(() => here)
              .then((page) => {
                if (page === here) enter();
                else window.location.assign(page);
              });
          }}
        />
      </WorkspaceAccessProvider>
    );
  }
  if (
    review.readOnly === false &&
    selected &&
    identityKey &&
    gateIntentId === selected.intentId &&
    !eligibleForSelection
  ) {
    const profile = (
      <AccountProfile
        key={`${identityKey}:${selected.intentId}`}
        selectedFile={selected.file}
        onEligible={() => {
          if (eligibilityKey) {
            eligibleReceiptRef.current = eligibilityKey;
            setEligibleReceipt(eligibilityKey);
          }
          gateIntentRef.current = null;
          setGateIntentId((current) =>
            current === selected.intentId ? null : current,
          );
        }}
        onSignIn={() => {
          setAuthRequested(true);
          setView({ kind: "loading" });
          setAttempt((value) => value + 1);
        }}
      />
    );
    return (
      <WorkspaceAccessProvider value={accessValue}>
        <AppFrame key={frameRound} embedded={embedded}>
          {embedded ? (
            <div style={{ ...shellStyle, minHeight: "auto" }}>{profile}</div>
          ) : (
            <AcquisitionShell authenticated homeHref="/">
              {profile}
            </AcquisitionShell>
          )}
        </AppFrame>
      </WorkspaceAccessProvider>
    );
  }
  if (view.kind === "ready" || (!embedded && view.kind === "unauthenticated"))
    return (
      <WorkspaceAccessProvider value={accessValue}>
        <AppFrame key={frameRound} embedded={embedded}>
          {view.kind === "ready" && !salesXrayEnabled ? (
            <AcquisitionShell
              authenticated
              active={activeFor(pathname)}
              pageName={
                pathname === "/settings" || pathname?.startsWith("/settings/")
                  ? "Settings"
                  : undefined
              }
            >
              <WorkspaceNoAccess workspace={null} />
            </AcquisitionShell>
          ) : (
            children
          )}
        </AppFrame>
      </WorkspaceAccessProvider>
    );
  // A failed check keeps the app frame and skeleton; a corner card explains
  // and tries again by itself.
  if (
    view.kind === "loading" ||
    (!embedded && view.kind === "unauthenticated") ||
    (!embedded && view.kind === "unavailable")
  )
    return (
      <WorkspaceAccessProvider value={accessValue}>
        {embedded ? null : <DoorCover />}
        <AppFrame key={frameRound} embedded={embedded}>
          {routeOutline ? (
            <RouteLoading />
          ) : (
            <AcquisitionShell
              authenticated={false}
              loading
              active={activeFor(pathname)}
              mobileFit={studioPath || callPath}
              heroStage={studioPath ? "welcome" : undefined}
              pageName={
                pathname === "/settings" || pathname?.startsWith("/settings/")
                  ? "Settings"
                  : undefined
              }
            >
              {/* The page's own skeleton where it has one, so nothing moves. */}
              {pathname === "/organisation" ? (
                <OrganisationPageSkeleton />
              ) : pathname === "/organisation/invites" ? (
                <InvitesSkeleton />
              ) : pathname === "/organisation/insights" ? (
                <InsightsSkeleton />
              ) : pathname?.startsWith("/organisation/people/") ? (
                <PersonSkeleton />
              ) : pathname === "/dashboard" ? (
                <DashboardSkeleton />
              ) : pathname === "/coaching" ? (
                <CoachingSkeleton />
              ) : pathname === "/settings" ||
                pathname?.startsWith("/settings/") ? (
                <SettingsSkeleton />
              ) : studioPath ? (
                <NewAnalysisSkeletonContent />
              ) : callPath ? (
                <CallOpeningSkeletonContent />
              ) : callsPath ? (
                <CallsSkeleton />
              ) : (
                <PageSkeleton variant={skeletonVariant(pathname)} />
              )}
            </AcquisitionShell>
          )}
          {view.kind === "unavailable" ? (
            <ConnectionNotice
              message={view.message}
              failures={failures}
              onRetry={retry}
            />
          ) : null}
        </AppFrame>
      </WorkspaceAccessProvider>
    );
  const chooser = view.kind === "chooser" || view.kind === "selecting";
  const heading = chooser
    ? "Choose your Sales XRay workspace."
    : view.kind === "empty"
      ? "No workspace is ready yet."
      : view.kind === "unauthenticated"
        ? openingExistingCall
          ? "Sign in to open your saved call."
          : "Sign in to analyse your calls."
        : "Workspace access needs attention.";

  return (
    <WorkspaceAccessProvider value={accessValue}>
      <Main
        className="xray-app simple-app"
        data-theme={theme?.resolved ?? "light"}
        data-variant={variant}
        style={
          embedded
            ? {
                ...shellStyle,
                minHeight: "auto",
                padding: "24px 0",
                background: "transparent",
              }
            : shellStyle
        }
        aria-busy={view.kind === "selecting"}
      >
        {!embedded && (
          <div className="standalone-account-navigation">
            <AccountNavigation compact />
          </div>
        )}
        <section
          style={cardStyle}
          aria-labelledby="sales-xray-workspace-heading"
        >
          {!embedded && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 11,
                marginBottom: 22,
                color: "var(--mint)",
                fontSize: 13,
                fontWeight: 650,
              }}
            >
              <ShieldCheck size={20} aria-hidden="true" />
              <span>Authority Closers · Sales XRay</span>
            </div>
          )}
          <h1
            id="sales-xray-workspace-heading"
            style={{
              margin: "0 0 8px",
              fontFamily: "var(--lx-font-ui, inherit)",
              fontSize: 24,
              fontWeight: 700,
              letterSpacing: -0.4,
            }}
          >
            {heading}
          </h1>
          {view.kind === "unauthenticated" ? (
            <>
              <p>
                {openingExistingCall
                  ? "Sign in with the account that owns this saved call."
                  : "Use your AC account to keep your calls, reports and remaining minutes together."}
              </p>
              {review.readOnly === false ? (
                <button
                  data-sx-feature="standalone_studio_main_sign_in"
                  type="button"
                  className="primary-button"
                  onClick={requestAccountSignIn}
                >
                  Sign in <ArrowRight size={16} aria-hidden="true" />
                </button>
              ) : (
                <Link
                  data-sx-feature="standalone_studio_main_sign_in"
                  href="/login"
                  className="primary-button"
                >
                  Sign in <ArrowRight size={16} aria-hidden="true" />
                </Link>
              )}
            </>
          ) : chooser ? (
            <>
              <p style={{ margin: "0 0 22px", color: "var(--muted)" }}>
                Select a workspace to open its calls and reports.
              </p>
              {view.error ? (
                <p
                  role="alert"
                  style={{
                    margin: "0 0 18px",
                    padding: "11px 13px",
                    border: "1px solid var(--danger)",
                    borderRadius: 7,
                    background: "var(--danger-bg)",
                    color: "var(--danger)",
                    fontSize: 12,
                  }}
                >
                  {view.error}
                </p>
              ) : null}
              <div style={{ display: "grid", gap: 10 }}>
                {view.choices.workspaces.map((workspace) => (
                  <button
                    data-sx-feature="standalone_studio_main_choose_workspace"
                    key={workspace.tenant_id}
                    type="button"
                    className="secondary-button"
                    data-tenant-id={workspace.tenant_id}
                    disabled={view.kind === "selecting"}
                    onClick={() =>
                      void chooseWorkspace(view.choices, workspace.tenant_id)
                    }
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      width: "100%",
                      textAlign: "left",
                    }}
                  >
                    <span>{workspace.name}</span>
                    {view.kind === "selecting" &&
                    view.selectedTenantId === workspace.tenant_id ? (
                      <span aria-live="polite">Opening…</span>
                    ) : (
                      <ArrowRight size={17} aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
            </>
          ) : view.kind === "empty" ? (
            <>
              <p style={{ margin: "0 0 22px", color: "var(--muted)" }}>
                Your account has no Sales XRay workspace assignment yet. Contact
                your administrator, then try again.
              </p>
              <button
                data-sx-feature="standalone_studio_main_try_again"
                type="button"
                className="secondary-button"
                onClick={retry}
              >
                <RefreshCw size={16} aria-hidden="true" /> Try again
              </button>
            </>
          ) : (
            <>
              <p
                role={view.kind === "unavailable" ? "alert" : undefined}
                style={{ margin: "0 0 22px", color: "var(--muted)" }}
              >
                {view.kind === "unavailable"
                  ? view.message
                  : "Workspace access is unavailable right now."}
              </p>
              <button
                data-sx-feature="standalone_studio_main_try_again"
                type="button"
                className="secondary-button"
                onClick={retry}
              >
                <RefreshCw size={16} aria-hidden="true" /> Try again
              </button>
            </>
          )}
        </section>
      </Main>
    </WorkspaceAccessProvider>
  );
}
