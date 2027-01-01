import { CALLS_PAGE_NAME } from "../calls-page-name";
import {
  AudioLines,
  BrainCircuit,
  Contact,
  GraduationCap,
  LayoutGrid,
  LineChart,
  Megaphone,
  MessageCircleQuestion,
  MessagesSquare,
  Store,
  MapPinned,
  TrendingUp,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import { CAMPAIGNS_HREF } from "../campaigns/campaigns-href";
import { LEAKAGE_HREF, LeakyPipe } from "../leakage/leaky-pipe";
import { MAP_HREF } from "../map/map-href";
import { MARKET_HREF } from "../market/market-on";
import { HUB_PATH, HUB_TABS, hubHref } from "../organisation/hub-tabs";
import { SETUP_TABS } from "../organisation/setup-tabs";

/**
 * The sidebar's areas and their pages (owner, dev #8, 26 Oct 2026: the one
 * long list was "cluttered, no clean distinctions"). As Pulse draws it, the
 * ribbon shows the areas and the panel beside it only the current area's
 * pages; both are drawn from this list.
 */
export type AreaKey = "home" | "work" | "team" | "results";

/** A page's sub-place: text only under it, lit while the page shows its ?tab=. */
export type SidebarSub = {
  label: string;
  href: string;
  path: string;
  tab: string;
};

export type SidebarPage = {
  /** The shell's place for the page (or "reports"), and its data-place. */
  key: string;
  /** The organisation hub's sections: lit on the hub while it shows this
   *  ?tab= (Overview with none). */
  hubTab?: string;
  label: string;
  /** The accessible name, where it says more than the label. */
  name?: string;
  href: string;
  icon: LucideIcon;
  subs?: SidebarSub[];
};

export type SidebarArea = {
  key: AreaKey;
  label: string;
  /** Where a tap on the area goes: its first page (Team: Team & roles). */
  href: string;
  icon: LucideIcon;
  pages: SidebarPage[];
};

/** Every open lead (owner, 23 Oct 2026: "All leads one tap from anywhere"). */
export const ALL_LEADS_HREF = "/leads?tab=all&stage=open";

/**
 * Team & roles, where the rail's Team goes inside an organisation (IA-fix,
 * 11 Dec 2026). It went to /organisation, which the server sends on to the
 * Settings hub: a new admin's 70 minutes (9 Dec) went rail Team → Settings →
 * a group → a section 12 times. Old /organisation links still redirect.
 */
export const TEAM_ROLES_HREF = "/settings/team";

/**
 * Team's pages: every section of the organisation hub, from the hub's own
 * list in its order (orchestrator, 26 Oct 2026: on a computer the panel is the
 * hub's only section nav, so it lists them all, Insights and Plan & billing
 * included); the managers' sections only for those who may see the team.
 * Outside an organisation the hub is the organisation view: Overview only.
 */
function hubPages(
  organisation: boolean,
  manager: boolean,
  manages: boolean,
  billing: boolean,
): SidebarPage[] {
  return HUB_TABS.filter(
    (tab) =>
      // Classic's panel stays as it is: Team & roles has the way there.
      tab.id !== "team-day" &&
      (organisation || tab.id === "overview") &&
      (manager || !tab.managers) &&
      (manages || !SETUP_TABS.has(tab.id)) &&
      (billing || tab.id !== "plan"),
  ).map((tab) =>
    tab.id === "overview"
      ? {
          key: "organisation",
          hubTab: "overview",
          label: tab.label,
          name: "Organisation overview",
          href: hubHref(tab),
          icon: tab.icon,
        }
      : tab.href
        ? // A section with a page of its own (Insights, Plan & billing) is
          // lit by that page's place.
          { key: tab.id, label: tab.label, href: tab.href, icon: tab.icon }
        : {
            key: `organisation-${tab.id}`,
            hubTab: tab.id,
            label: tab.label,
            href: hubHref(tab),
            icon: tab.icon,
          },
  );
}

export function sidebarAreas({
  organisation,
  team,
  manager,
  manages = manager,
  billing = manages,
  brain = false,
  map = false,
  market = false,
}: {
  /** An organisation is the selected workspace. */
  organisation: boolean;
  /** Show the Team area: in an organisation, or on its hub. */
  team: boolean;
  /** May see the team (roles.ts "team.view"): the hub's managers' tabs. */
  manager: boolean;
  /** May change how leads work (roles.ts "leads.manage"): the setup tabs. */
  manages?: boolean;
  /** May see billing (roles.ts "billing.view"): Plan & billing (persona QA,
      31 Oct 2026: a sales manager saw it). */
  billing?: boolean;
  /** Founders Brain is on for this company (ask-dipak/brain-on.ts). */
  brain?: boolean;
  /** The map has a place on it (map/map-door.ts). */
  map?: boolean;
  /** Your market is on for this company (market/market-on.ts). */
  market?: boolean;
}): SidebarArea[] {
  const areas: SidebarArea[] = [
    {
      key: "home",
      label: "Home",
      href: "/dashboard",
      icon: LayoutGrid,
      pages: [
        {
          key: "dashboard",
          label: "Home",
          href: "/dashboard",
          icon: LayoutGrid,
        },
      ],
    },
    {
      key: "work",
      label: "Work",
      href: "/leads",
      icon: Contact,
      pages: [
        {
          key: "leads",
          label: "Leads",
          href: "/leads",
          icon: Contact,
          subs: organisation
            ? [
                {
                  label: "All leads",
                  href: ALL_LEADS_HREF,
                  path: "/leads",
                  tab: "all",
                },
              ]
            : undefined,
        },
        { key: "chats", label: "Chats", href: "/chats", icon: MessagesSquare },
        {
          key: "calls",
          label: CALLS_PAGE_NAME,
          href: "/analysis/calls",
          icon: AudioLines,
        },
        {
          key: "prospects",
          label: "Prospects",
          href: "/prospects",
          icon: Users,
        },
      ],
    },
  ];
  if (team)
    areas.push({
      key: "team",
      label: "Team",
      // Outside an organisation (on its hub) Team stays the organisation view.
      href: organisation ? TEAM_ROLES_HREF : HUB_PATH,
      icon: UsersRound,
      pages: hubPages(organisation, manager, manages, billing),
    });
  areas.push({
    key: "results",
    label: "Results",
    href: "/reports",
    icon: LineChart,
    pages: [
      { key: "reports", label: "Results", href: "/reports", icon: LineChart },
      // For people who see the team: it counts everybody's leads.
      ...(organisation && manager
        ? [
            {
              key: "leakage",
              label: "Revenue leakage",
              href: LEAKAGE_HREF,
              icon: LeakyPipe,
            },
          ]
        : []),
      // What the company pays for its ads: those who manage its leads.
      ...(organisation && manages
        ? [
            {
              key: "campaigns",
              label: "Campaigns",
              href: CAMPAIGNS_HREF,
              icon: Megaphone,
            },
          ]
        : []),
      // Where your leads and customers are, once there is one.
      ...(organisation && map
        ? [{ key: "map", label: "Map", href: MAP_HREF, icon: MapPinned }]
        : []),
      // An extra: only where it is turned on (Your market, 26 Dec 2026).
      ...(organisation && manager && market
        ? [
            {
              key: "market",
              label: "Your market",
              href: MARKET_HREF,
              icon: Store,
            },
          ]
        : []),
      // Two of the phone's five tabs had no row here (22 Dec 2026): Growth
      // lit nothing and Ask Dipak lit Coaching.
      { key: "growth", label: "Growth", href: "/growth", icon: TrendingUp },
      {
        key: "coaching",
        label: "Coaching",
        href: "/coaching",
        icon: GraduationCap,
      },
      {
        key: "ask",
        label: "Ask Dipak",
        href: "/ask-dipak",
        icon: MessageCircleQuestion,
      },
      ...(brain
        ? [
            {
              key: "brain",
              label: "Founders Brain",
              href: "/ask-dipak?view=brain",
              icon: BrainCircuit,
            },
          ]
        : []),
    ],
  });
  return areas;
}

/** The area a place belongs to; Account belongs to none. */
export function areaFor(
  place: string | undefined,
  reports: boolean,
): AreaKey | null {
  if (reports) return "results";
  switch (place) {
    case "dashboard":
      return "home";
    case "leads":
    case "chats":
    case "calls":
    case "prospects":
    case "analyse":
      return "work";
    case "organisation":
    case "insights":
      return "team";
    case "growth":
    case "coaching":
    case "ask":
    case "review":
      return "results";
    default:
      return null;
  }
}

/** The place whose row a page lights in the panel: a person's page belongs to
 *  Team, not to the group's first row; Revenue leakage, Campaigns, the
 *  Map and Your market have rows of their own under Results. */
export const rowPlaceFor = (
  place: string | undefined,
  pathname: string | null | undefined,
) =>
  pathname?.startsWith("/organisation/people/") ||
  pathname === "/organisation/team"
    ? "team"
    : pathname && `${pathname}/`.startsWith(`${LEAKAGE_HREF}/`)
      ? "leakage"
      : pathname && `${pathname}/`.startsWith(`${CAMPAIGNS_HREF}/`)
        ? "campaigns"
        : pathname && `${pathname}/`.startsWith(`${MARKET_HREF}/`)
          ? "market"
          : pathname && `${pathname}/`.startsWith(`${MAP_HREF}/`)
            ? "map"
            : place;

/** Whether a page's row is lit: Reports sits on Home's place in the shell;
 *  the hub's sections light by the ?tab= the hub shows (`tab`). */
export function pageHere(
  key: string,
  place: string | undefined,
  reports: boolean,
  hub?: { section: string; tab: string | null },
): boolean {
  if (hub)
    return place === "organisation" && (hub.tab ?? "overview") === hub.section;
  if (
    place === "leakage" ||
    place === "campaigns" ||
    place === "market" ||
    place === "map"
  )
    return key === place;
  if (key === "reports") return reports;
  return place === key && !reports;
}
