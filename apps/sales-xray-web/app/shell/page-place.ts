import { tabPlaceOf } from "./tab-places";

/**
 * Where a page stands, for the phone's top bar. The five tabs need no name
 * there (the tab bar lights them). Every other page shows Back and its own
 * name in the same place and size, so a person always sees where they are
 * and how they leave. Back returns to the page they came from (step-back.ts);
 * `up` is one step up in the app, where it leads when the page was opened
 * from outside: a notification, a link.
 */
export type PagePlace = {
  /** The page's name; a page may say a closer one itself (phone-head.ts). */
  title?: string;
  up: string;
  /** Shows Back on a computer too: the menu there does not lead to it. */
  back?: true;
};

const PLACES: readonly (readonly [
  root: string,
  up: string,
  title?: string,
  back?: true,
])[] = [
  // Under Leads.
  ["/leads/notes", "/leads", "Notes", true],
  ["/leads/shelf", "/leads", "Archived", true],
  ["/leads/summary", "/leads", "Today’s summary", true],
  ["/leads/alerts", "/leads", "Alerts", true],
  ["/leads/money/commission", "/leads/money", "Commission", true],
  ["/leads/money", "/leads", "Money to collect", true],
  ["/leads/products", "/leads", "Products", true],
  ["/leads/older", "/leads", "Older"],
  ["/prospects", "/leads", "Prospects"],
  ["/outreach", "/leads", "Outreach"],
  // Under Calls.
  ["/analysis/new", "/analysis/calls"],
  ["/analysis", "/analysis/calls"],
  // Results and what it opens.
  ["/reports/leakage", "/reports", "Revenue leakage", true],
  [
    "/reports/campaigns/tracking",
    "/reports/campaigns",
    "Is tracking working?",
    true,
  ],
  ["/reports/campaigns", "/reports", "Campaigns", true],
  ["/reports/market", "/reports", "Your market", true],
  ["/reports/map", "/reports", "Map", true],
  ["/reports", "/dashboard", "Results"],
  ["/coaching/guide", "/coaching", "Dipak’s answers", true],
  ["/coaching", "/growth", "Coaching"],
  ["/review/figures", "/review", "Gold set"],
  ["/review", "/reports", "Review"],
  // The organisation and Settings.
  ["/organisation/insights", "/reports", "Insights"],
  ["/organisation/invites", "/dashboard", "Invitations"],
  ["/organisation/people", "/settings/team", "Team"],
  ["/organisation/team", "/dashboard", "Team", true],
  ["/organisation/stages", "/settings", "Lead stages", true],
  ["/organisation", "/dashboard", "Organisation"],
  ["/settings", "/dashboard", "Settings"],
];

const under = (path: string, root: string) =>
  path === root || path.startsWith(`${root}/`);

/** The place of a page that is not a tab; null for a tab, a report and any
 *  address the app has no place for. */
export function pagePlaceOf(
  pathname: string | null | undefined,
): PagePlace | null {
  const path = pathname?.replace(/\/$/, "");
  if (!path || tabPlaceOf(path)) return null;
  // A call and its report have a bar of their own.
  if (under(path, "/analysis/calls") || under(path, "/analysis/sample"))
    return null;
  // The most exact address comes first in the list.
  const found = PLACES.find(([root]) => under(path, root));
  if (!found) return null;
  const [root, up, title, back] = found;
  // One prospect goes up to the list of them.
  const one = root === "/prospects" && path !== root;
  return {
    up: one ? root : up,
    ...(title ? { title } : {}),
    ...(back ? { back } : {}),
  };
}
