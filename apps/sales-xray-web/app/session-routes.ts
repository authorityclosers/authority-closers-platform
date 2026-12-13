import { UUID_RE } from "./uuid";

export const SHELL_ROUTES = new Set([
  "/",
  "/dashboard",
  "/calls",
  "/prospects",
  "/account",
  "/organisation",
  "/organisation/invites",
  // The company view for owners and admins (AUT-1798).
  "/organisation/insights",
  "/analysis",
  "/analysis/new",
  "/analysis/calls",
  // Coaching keeps the signed-in session across navigation, so it opens
  // without re-checking the account (AUT-1678).
  "/coaching",
  // Sales Xray CRM: the seller's lead desk (owner order 16 Oct 2026).
  "/leads",
  // Notes, all written on the seller's leads (owner, 25 Oct 2026).
  "/leads/notes",
  // Archived and the Bin, each with Restore (owner's M3-A, 17 Nov 2026).
  "/leads/shelf",
  // An owner alert's list and the day's summary (competitor teardown 19 and
  // 20, 1 Nov 2026); without them they stayed a skeleton, as Performance did.
  "/leads/alerts",
  "/leads/summary",
  // Chats: WhatsApp, Messenger and Instagram in one inbox (owner, 20 Oct 2026).
  "/chats",
  // Settings and each of its sections (owner, 20 Oct 2026).
  "/settings",
  // Reports: every kind of report in one place (owner, 25 Oct 2026).
  "/reports",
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

// The payment return also confirms the signed-in identity.
export const PURCHASE_ROUTES = new Set(["/plans", "/account/billing/return"]);

const UUID = UUID_RE.source.slice(1, -1);
export const SHELL_ROUTE_PATTERNS = [
  /^\/settings\/(group\/)?[a-z-]+$/,
  new RegExp(`^/analysis/calls/${UUID}$`, "i"),
  new RegExp(`^/(prospects|organisation/people)/${UUID}$`),
];

/** Static exports and the regular app accept the same optional trailing slash. */
export function isShellRoute(pathname: string | null) {
  if (!pathname) return false;
  const route = pathname.replace(/\/$/, "") || "/";
  return (
    SHELL_ROUTES.has(route) ||
    SHELL_ROUTE_PATTERNS.some((pattern) => pattern.test(route))
  );
}
