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
import { callIdFromPath, storyIdFromPath } from "../analysis-routes";
import { StoryOpening } from "../call-story/story-opening";
import { isShellRoute } from "../app-session";
import { AskDipakOutline, opensAskHome } from "../ask-dipak/ask-dipak-outline";
import { LeadsWaiting } from "../leads/leads-skeleton";
import type { Shelf } from "../leads/shelf-client";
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
const CampaignsLoading = dynamic(() => import("../reports/campaigns/loading"), {
  loading: ResultsWaiting,
});
const TrackingLoading = dynamic(
  () => import("../reports/campaigns/tracking/loading"),
  { loading: ResultsWaiting },
);
const MapLoading = dynamic(() => import("../reports/map/loading"), {
  loading: ResultsWaiting,
});
const MarketLoading = dynamic(() => import("../reports/market/loading"), {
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
const TeamDayLoading = dynamic(() => import("../organisation/team/loading"), {
  loading: SharedWaiting,
});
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
  | "campaigns"
  | "tracking"
  | "market"
  | "map"
  | "leads"
  | "alerts"
  | "money"
  | "products"
  | "commission"
  | "notes"
  | "older"
  | "shelf"
  | "summary"
  | "chats"
  | "calls"
  | "prospect"
  | "prospects"
  | "coaching"
  | "insights"
  | "invites"
  | "person"
  | "team-day"
  | "organisation"
  | "settings"
  | "account"
  | "story"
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
  if (storyIdFromPath(route) !== null) return "story";
  if (callIdFromPath(route) !== null || under(route, "/analysis/sample"))
    return "call";
  if (under(route, "/dashboard")) return "dashboard";
  if (under(route, "/growth")) return "growth";
  if (under(route, "/ask-dipak")) return "ask";
  if (under(route, "/reports/leakage")) return "leakage";
  if (under(route, "/reports/campaigns/tracking")) return "tracking";
  if (under(route, "/reports/campaigns")) return "campaigns";
  if (under(route, "/reports/market")) return "market";
  if (under(route, "/reports/map")) return "map";
  if (under(route, "/reports")) return "reports";
  // The pages under Leads are not its list: their own outlines and names.
  if (under(route, "/leads/alerts")) return "alerts";
  if (under(route, "/leads/money/commission")) return "commission";
  if (under(route, "/leads/money")) return "money";
  if (under(route, "/leads/products")) return "products";
  if (under(route, "/leads/notes")) return "notes";
  if (under(route, "/leads/older")) return "older";
  if (under(route, "/leads/shelf")) return "shelf";
  if (under(route, "/leads/summary")) return "summary";
  if (under(route, "/leads")) return "leads";
  if (under(route, "/chats")) return "chats";
  if (under(route, "/analysis") || under(route, "/calls")) return "calls";
  if (/^\/prospects\/[^/]+$/.test(route)) return "prospect";
  if (under(route, "/prospects")) return "prospects";
  if (under(route, "/coaching")) return "coaching";
  if (under(route, "/organisation/insights")) return "insights";
  if (under(route, "/organisation/invites")) return "invites";
  if (under(route, "/organisation/people")) return "person";
  if (under(route, "/organisation/team")) return "team-day";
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
  active?:
    | "dashboard"
    | "leads"
    | "chats"
    | "insights"
    | "organisation"
    | "review";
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
function UnderLeads({ name }: { name: string }) {
  return <OutlineLoading active="leads" pageName={name} />;
}
function AlertsWaiting() {
  return <UnderLeads name="Alerts" />;
}
function MoneyWaiting() {
  return <UnderLeads name="Money to collect" />;
}
function ProductsWaiting() {
  return <UnderLeads name="Products" />;
}
function CommissionWaiting() {
  return <UnderLeads name="Commission" />;
}
function NotesWaiting() {
  return <UnderLeads name="Notes" />;
}
function OlderWaiting() {
  return <UnderLeads name="Older" />;
}
/** Archived or the Bin, as the address or the pressed link asks. */
function askedShelf(): Shelf {
  const search = /^\/leads\/shelf\/?$/.test(window.location.pathname)
    ? window.location.search
    : (lastAsked().split("#")[0].split("?")[1] ?? "");
  return new URLSearchParams(search).get("shelf") === "bin"
    ? "bin"
    : "archived";
}
function useAskedShelf(): Shelf {
  return useSyncExternalStore(subscribeNothing, askedShelf, () => "archived");
}
function ShelfWaiting() {
  return <UnderLeads name={useAskedShelf() === "bin" ? "Bin" : "Archived"} />;
}
function SummaryWaiting() {
  return <UnderLeads name="Today’s summary" />;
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
  campaigns: late(
    () =>
      import("../reports/campaigns/loading").then((module) => module.default),
    ResultsWaiting,
  ),
  tracking: late(
    () =>
      import("../reports/campaigns/tracking/loading").then(
        (module) => module.default,
      ),
    ResultsWaiting,
  ),
  market: late(
    () => import("../reports/market/loading").then((module) => module.default),
    ResultsWaiting,
  ),
  map: late(
    () => import("../reports/map/loading").then((module) => module.default),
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
  alerts: late(
    () =>
      import("../leads/alerts/alerts-page").then(
        (module) => module.AlertsSkeleton,
      ),
    AlertsWaiting,
  ),
  money: late(
    () =>
      import("../leads/money/money-page").then(
        (module) => module.MoneySkeleton,
      ),
    MoneyWaiting,
  ),
  products: late(
    () =>
      import("../leads/products/products-page").then(
        (module) => module.ProductsSkeleton,
      ),
    ProductsWaiting,
  ),
  commission: late(
    () =>
      import("../leads/money/commission/commission-page").then(
        (module) => module.CommissionSkeleton,
      ),
    CommissionWaiting,
  ),
  notes: late(
    () =>
      import("../leads/notes/notes-page").then(
        (module) => module.NotesSkeleton,
      ),
    NotesWaiting,
  ),
  shelf: late(
    () =>
      import("../leads/shelf/shelf-page").then(({ ShelfSkeleton }) => {
        function TappedShelf() {
          return <ShelfSkeleton shelf={useAskedShelf()} />;
        }
        return TappedShelf;
      }),
    ShelfWaiting,
  ),
  summary: late(
    () =>
      import("../leads/summary/summary-page").then(
        (module) => module.SummarySkeleton,
      ),
    SummaryWaiting,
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
  "team-day": late(
    () =>
      import("../organisation/team/loading").then((module) => module.default),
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
    case "story":
      return <StoryOpening />;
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
    case "campaigns":
      return <CampaignsLoading />;
    case "tracking":
      return <TrackingLoading />;
    case "market":
      return <MarketLoading />;
    case "map":
      return <MapLoading />;
    case "leads":
      return <LeadsWaiting />;
    case "alerts":
      return <AlertsWaiting />;
    case "money":
      return <MoneyWaiting />;
    case "products":
      return <ProductsWaiting />;
    case "commission":
      return <CommissionWaiting />;
    case "notes":
      return <NotesWaiting />;
    case "older":
      return <OlderWaiting />;
    case "shelf":
      return <ShelfWaiting />;
    case "summary":
      return <SummaryWaiting />;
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
    case "team-day":
      return <TeamDayLoading />;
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
