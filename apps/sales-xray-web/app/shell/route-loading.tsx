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
 * Only the shared outline, Leads' and a report's are part of every page's
 * code (a tapped report shows its own outline from the first frame); each
 * other page's outline loads on demand (the shared one holds its place).
 * A page whose outline lives inside its own big module (Insights, Invites,
 * Review) gets the shared outline in its place in the frame.
 */
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";

import { AcquisitionShell } from "../acquisition-shell";
import { callIdFromPath } from "../analysis-routes";
import { isShellRoute } from "../app-session";
import { LeadsSkeleton } from "../leads/leads-skeleton";
import { useWorkspaceAccess } from "../workspace-access";
import { CallOpeningSkeleton } from "./call-opening-skeleton";
import { PageSkeleton, type SkeletonVariant } from "./page-skeleton";

// Each page's own outline loads with that page's code, not with every page
// (its styles were in front of every first paint: Leads cold load, owner
// bug #67). Until it arrives, the shared outline holds its place.
const AccountLoading = dynamic(() => import("../account/loading"), {
  loading: () => <OutlineLoading />,
});
const NewAnalysisSkeleton = dynamic(
  () =>
    import("../analysis/new/new-analysis-skeleton").then(
      (module) => module.NewAnalysisSkeleton,
    ),
  {
    loading: () => <OutlineLoading />,
  },
);
const AskDipakLoading = dynamic(
  () =>
    import("../ask-dipak/ask-dipak-page").then(
      (module) => module.AskDipakSkeleton,
    ),
  {
    loading: () => <OutlineLoading pageName="Ask Dipak" />,
  },
);
const ReportsLoading = dynamic(() => import("../reports/loading"), {
  loading: () => <OutlineLoading active="dashboard" />,
});
const LeakageLoading = dynamic(() => import("../reports/leakage/loading"), {
  loading: () => <OutlineLoading active="dashboard" />,
});
const CallsLoading = dynamic(() => import("../calls/loading"), {
  loading: () => <OutlineLoading />,
});
const ChatsSkeleton = dynamic(
  () =>
    import("../chats/chats-skeleton").then((module) => module.ChatsSkeleton),
  {
    // Full screen on a phone, as Chats itself: no bars that then vanish.
    loading: () => <OutlineLoading active="chats" immersive />,
  },
);
const CoachingLoading = dynamic(() => import("../coaching/loading"), {
  loading: () => <OutlineLoading />,
});
const DashboardLoading = dynamic(() => import("../dashboard/loading"), {
  loading: () => <OutlineLoading variant="dashboard" />,
});
// Growth opens on its own outline under its own name, never another page's
// title (robot 2ac64000, 3 Nov 2026: "New analysis" on two lines, then
// "Growth" on one, moved the page).
const GrowthLoading = dynamic(
  () =>
    import("../performance/performance-page").then((module) => {
      function GrowthSkeleton() {
        return <module.PerformanceSkeleton title="Growth" visual />;
      }
      return GrowthSkeleton;
    }),
  {
    loading: () => <OutlineLoading active="dashboard" pageName="Growth" />,
  },
);
const OrganisationLoading = dynamic(() => import("../organisation/loading"), {
  loading: () => <OutlineLoading />,
});
const PersonLoading = dynamic(
  () => import("../organisation/people/[personId]/loading"),
  {
    loading: () => <OutlineLoading />,
  },
);
const ProspectDetailLoading = dynamic(
  () => import("../prospects/[prospectId]/loading"),
  {
    loading: () => <OutlineLoading />,
  },
);
const ProspectsLoading = dynamic(() => import("../prospects/loading"), {
  loading: () => <OutlineLoading />,
});
const SettingsSkeleton = dynamic(
  () =>
    import("../settings/settings-skeleton").then(
      (module) => module.SettingsSkeleton,
    ),
  {
    loading: () => <OutlineLoading />,
  },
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
function SettingsLoading() {
  const access = useWorkspaceAccess();
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={!access}
      homeHref="/"
      active="account"
      mobileFit={false}
    >
      <SettingsSkeleton />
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

/**
 * The outline for the address being loaded, or for `pathname` when the
 * frame shows it before the router has moved (screen-transition.ts).
 */
export function RouteLoading({ pathname }: { pathname?: string }) {
  const current = usePathname();
  switch (routeLoadingKind(pathname ?? current)) {
    case "new":
      return <NewAnalysisSkeleton />;
    case "call":
      return <CallOpeningSkeleton />;
    case "dashboard":
      return <DashboardLoading />;
    case "growth":
      return <GrowthLoading />;
    case "ask":
      return <AskDipakLoading />;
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
