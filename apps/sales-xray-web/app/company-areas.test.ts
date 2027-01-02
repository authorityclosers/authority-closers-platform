import { expect, it } from "vitest";
import { companyScreen } from "./company-areas";

it("opens only the explicit phone destinations, including invitation and account help", () => {
  for (const path of [
    "/dashboard",
    "/analysis/calls",
    "/calls",
    "/leads",
    "/settings",
    "/settings/team",
    "/settings/security",
    "/settings/privacy",
    "/settings/help",
    "/help/your-data",
    "/organisation/invites",
    "/auth/complete",
    "/contact",
    "/terms",
    "/privacy",
    "/account-closed",
    "/data-deletion",
  ]) {
    expect(companyScreen(path)).toBeTruthy();
    expect(companyScreen(path + "/")).toBe(companyScreen(path));
  }
});
it("does not inherit other pages under an allowed path", () => {
  for (const path of [
    "/analysis/calls/report",
    "/analysis/new",
    "/analysis/sample",
    "/ask-dipak",
    "/chats",
    "/reports",
    "/review",
    "/coaching",
    "/settings/apps",
    "/settings/group/plan",
    "/settings/call-uploads",
    "/settings/ai-apps",
    "/settings/developers",
    "/apps",
    "/checkout",
    "/plans",
    "/leads/alerts",
    "/leads/summary",
    "/leads/money",
    "/leads/../reports",
    "/settings%2fapps",
    "/leads?tab=sources",
    "constructor",
    "/unknown",
  ])
    expect(companyScreen(path)).toBeNull();
});
