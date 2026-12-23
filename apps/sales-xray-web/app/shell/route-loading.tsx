"use client";

/**
 * What the app shows while the next screen is on its way (owner, 20 Oct:
 * "anything we switch any page screen etc this wave comes up and its ugly").
 *
 * Next.js wraps every top-level page in the root loading screen, so opening
 * Leads, Calls or Settings used to draw New analysis (its wave and drop
 * area) until the page arrived. The root loading screen now draws the
 * outline of the screen being opened, in the same frame, so the only change
 * on arrival is the content filling in. Pages outside the app frame (sign
 * in, policies) get a quiet blank page instead of the app's frame.
 *
 * Only the shared outline, Leads', Ask Dipak's and a report's are part of every
 * page's code (a tapped one shows its own outline from the first frame); each
 * other page's outline loads on demand (the shared one holds its place).
 * A page whose outline lives inside its own big module (Insights, Invites,
 * Review) gets the shared outline in its place in the frame.
 */
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useSyncExternalStore, type ComponentType } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { callIdFromPath } from "../analysis-routes";
import { isShellRoute } from "../app-session";
import { AskDipakOutline, opensAskHome } from "../ask-dipak/ask-dipak-outline";
import { LeadsSkeleton } from "../leads/leads-skeleton";
import { late, type LatePart } from "../ui/late";
import { useWorkspaceAccess } from "../workspace-access";
import { CallOpeningSkeleton } from "./call-opening-skeleton";
import { PageSkeleton, type SkeletonVariant } from "./page-skeleton";
import { lastAsked } from "./screen-transition";

// Each page's own outline loads with that page's code, not with every page
// (its styles were in front of every first paint: Leads cold load, owner
// bug #67). Until it arrives, the shared outline holds its place.
//
// The root loading screen is drawn on the server too, so its outlines take
// next/dynamic; the frame's own, on a press, are TAPPED below.
const AccountLoading = dynamic(() => import("../account/loading"), {
  loading: SharedWaiting,
});
const NewAnalysisSkeleton = dynamic(
  () =>
    import("../analysis/new/new-analysis-skeleton").then(
      (module) => module.NewAnalysisSkeleton,
    ),
  { loading: SharedWaiting },
);
const ReportsLoading = dynamic(() => import("../reports/loading"), {
  loading: ResultsWaiting,
});
const LeakageLoading = dynamic(() => import("../reports/leakage/loading"), {
  loading: ResultsWaiting,
});
const CallsLoading = dynamic(() => import("../calls/loading"), {
  loading: SharedWaiting,
});
const ChatsSkeleton = dynamic(
  () =>
    import("../chats/chats-skeleton").then((module) => module.ChatsSkeleton),
  { loading: ChatsWaiting },
);
const CoachingLoading = dynamic(() => import("../coaching/loading"), {
  loading: SharedWaiting,
});
const DashboardLoading = dynamic(() => import("../dashboard/loading"), {
  loading: HomeWaiting,
});
const GrowthSkeleton = dynamic(
  () =>
    import("../performance/growth-skeleton").then(
      (module) => module.GrowthSkeleton,
    ),
  { loading: GrowthWaiting },
);
const OrganisationLoading = dynamic(() => import("../organisation/loading"), {
  loading: SharedWaiting,
});
const PersonLoading = dynamic(
  () => import("../organisation/people/[personId]/loading"),
  { loading: SharedWaiting },
);
const ProspectDetailLoading = dynamic(
  () => import("../prospects/[prospectId]/loading"),
  { loading: SharedWaiting },
);
const ProspectsLoading = dynamic(() => import("../prospects/loading"), {
  loading: SharedWaiting,
});
const SettingsSkeleton = dynamic(
  () =>
    import("../settings/settings-skeleton").then(
      (module) => module.SettingsSkeleton,
    ),
  { loading: SharedWaiting },
);

export type RouteLoadingKind =
  | "plain"
  | "new"
  | "call"
  | "dashboard"
  | "growth"
  | "ask"
  | "reports"
  | "leakage"
  | "leads"
  | "chats"
  | "calls"
  | "prospect"
  | "prospects"
  | "coaching"
  | "insights"
  | "invites"
  | "person"
  | "organisation"
  | "settings"
  | "account"
  | "review"
  | "page";

const under = (route: string, root: string) =>
  route === root || route.startsWith(`${root}/`);

/** Which outline an address loads with (trailing slash ignored). */
export function routeLoadingKind(pathname: string | null): RouteLoadingKind {
  const route = (pathname ?? "/").replace(/\/$/, "") || "/";
  if (under(route, "/review")) return "review";
  if (!isShellRoute(route)) return "plain";
  if (route === "/" || under(route, "/analysis/new")) return "new";
  if (callIdFromPath(route) !== null) return "call";
  if (under(route, "/dashboard")) return "dashboard";
  if (under(route, "/growth")) return "growth";
  if (under(route, "/ask-dipak")) return "ask";
  if (under(route, "/reports/leakage")) return "leakage";
  if (under(route, "/reports")) return "reports";
  if (under(route, "/leads")) return "leads";
  if (under(route, "/chats")) return "chats";
  if (under(route, "/analysis") || under(route, "/calls")) return "calls";
  if (/^\/prospects\/[^/]+$/.test(route)) return "prospect";
  if (under(route, "/prospects")) return "prospects";
  if (under(route, "/coaching")) return "coaching";
  if (under(route, "/organisation/insights")) return "insights";
  if (under(route, "/organisation/invites")) return "invites";
  if (under(route, "/organisation/people")) return "person";
  if (under(route, "/organisation")) return "organisation";
  if (under(route, "/settings")) return "settings";
  if (under(route, "/account")) return "account";
  return "page";
}

/** Settings while its section loads: the frame, side list and panels. */
function SettingsLoading({
  Outline = SettingsSkeleton,
}: {
  Outline?: ComponentType;
}) {
  const access = useWorkspaceAccess();
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={!access}
      homeHref="/"
      active="account"
      mobileFit={false}
    >
      <Outline />
    </AcquisitionShell>
  );
}

/** The shared outline, in the frame with the right place lit. */
function OutlineLoading({
  active,
  immersive,
  pageName,
  variant = "list",
}: {
  active?: "dashboard" | "chats" | "insights" | "organisation" | "review";
  immersive?: boolean;
  /** The page's own name in the top bar while it loads. */
  pageName?: string;
  variant?: SkeletonVariant;
}) {
  const access = useWorkspaceAccess();
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={!access}
      active={active}
      immersive={immersive}
      pageName={pageName}
    >
      <PageSkeleton variant={variant} />
    </AcquisitionShell>
  );
}

function SharedWaiting() {
  return <OutlineLoading />;
}
function HomeWaiting() {
  return <OutlineLoading variant="dashboard" />;
}
function ResultsWaiting() {
  return <OutlineLoading active="dashboard" />;
}
function GrowthWaiting() {
  return <OutlineLoading active="dashboard" pageName="Growth" />;
}
const isAskDipak = (path: string) => /^\/ask-dipak\/?$/.test(path);
const subscribeNothing = () => () => {};

/** Whether Ask Dipak opens on its home: what the address says where it is his
 *  already (a cold start, Back), else what the pressed link says. */
function askHomeOpens(): boolean {
  if (isAskDipak(window.location.pathname))
    return opensAskHome(window.location.search);
  const href = lastAsked();
  return !isAskDipak(href.split(/[?#]/)[0]) || opensAskHome(href);
}

function AskDipakWaiting() {
  const home = useSyncExternalStore(subscribeNothing, askHomeOpens, () => true);
  return <AskDipakOutline home={home} />;
}
/** Full screen on a phone, as Chats itself: no bars that then vanish. */
function ChatsWaiting() {
  return <OutlineLoading active="chats" immersive />;
}

/**
 * The frame's own outlines, for a press: a page's outline whose code is here
 * shows with the press itself. React would keep the shared one up for 0.3 s
 * first (late.tsx), often longer than the page takes to come, so a tab opened
 * on two outlines in a row.
 */
const TAPPED: Partial<Record<RouteLoadingKind, LatePart<object>>> = {
  account: late(
    () => import("../account/loading").then((module) => module.default),
    SharedWaiting,
  ),
  new: late(
    () =>
      import("../analysis/new/new-analysis-skeleton").then(
        (module) => module.NewAnalysisSkeleton,
      ),
    SharedWaiting,
  ),
  reports: late(
    () => import("../reports/loading").then((module) => module.default),
    ResultsWaiting,
  ),
  leakage: late(
    () => import("../reports/leakage/loading").then((module) => module.default),
    ResultsWaiting,
  ),
  calls: late(
    () => import("../calls/loading").then((module) => module.default),
    SharedWaiting,
  ),
  chats: late(
    () =>
      import("../chats/chats-skeleton").then((module) => module.ChatsSkeleton),
    ChatsWaiting,
  ),
  coaching: late(
    () => import("../coaching/loading").then((module) => module.default),
    SharedWaiting,
  ),
  dashboard: late(
    () => import("../dashboard/loading").then((module) => module.default),
    HomeWaiting,
  ),
  growth: late(
    () =>
      import("../performance/growth-skeleton").then(
        (module) => module.GrowthSkeleton,
      ),
    GrowthWaiting,
  ),
  organisation: late(
    () => import("../organisation/loading").then((module) => module.default),
    SharedWaiting,
  ),
  person: late(
    () =>
      import("../organisation/people/[personId]/loading").then(
        (module) => module.default,
      ),
    SharedWaiting,
  ),
  prospect: late(
    () =>
      import("../prospects/[prospectId]/loading").then(
        (module) => module.default,
      ),
    SharedWaiting,
  ),
  prospects: late(
    () => import("../prospects/loading").then((module) => module.default),
    SharedWaiting,
  ),
  settings: late(
    () =>
      import("../settings/settings-skeleton").then((module) => {
        function TappedSettings() {
          return <SettingsLoading Outline={module.SettingsSkeleton} />;
        }
        return TappedSettings;
      }),
    SharedWaiting,
  ),
};

/** Fetches the outline an address opens with, before it is pressed. */
export function readyOutline(href: string) {
  void TAPPED[routeLoadingKind(href.split(/[?#]/)[0])]?.load();
}

/**
 * The outline for the address being loaded, or for `pathname` when the
 * frame shows it before the router has moved (screen-transition.ts).
 */
export function RouteLoading({ pathname }: { pathname?: string }) {
  const current = usePathname();
  const kind = routeLoadingKind(pathname ?? current);
  const Tapped = pathname ? TAPPED[kind] : undefined;
  if (Tapped) return <Tapped />;
  switch (kind) {
    case "new":
      return <NewAnalysisSkeleton />;
    case "call":
      return <CallOpeningSkeleton />;
    case "dashboard":
      return <DashboardLoading />;
    case "growth":
      return <GrowthSkeleton />;
    case "ask":
      return <AskDipakWaiting />;
    case "reports":
      return <ReportsLoading />;
    case "leakage":
      return <LeakageLoading />;
    case "leads":
      return <LeadsSkeleton />;
    case "chats":
      return <ChatsSkeleton />;
    case "calls":
      return <CallsLoading />;
    case "prospect":
      return <ProspectDetailLoading />;
    case "prospects":
      return <ProspectsLoading />;
    case "coaching":
      return <CoachingLoading />;
    case "insights":
      return <OutlineLoading active="insights" variant="dashboard" />;
    case "invites":
      return <OutlineLoading active="organisation" />;
    case "person":
      return <PersonLoading />;
    case "organisation":
      return <OrganisationLoading />;
    case "settings":
      return <SettingsLoading />;
    case "account":
      return <AccountLoading />;
    case "review":
      return <OutlineLoading active="review" />;
    case "page":
      return <OutlineLoading />;
    case "plain":
      // Sign in, policies, plans: their own pages, never the app's frame.
      return (
        <div
          role="status"
          aria-busy="true"
          aria-label="Loading"
          style={{ minHeight: "100dvh" }}
        />
      );
  }
}
