import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { expect, it } from "vitest";

import { pagePlaceOf } from "./page-place";
import { TAB_PLACES } from "./tab-places";

const APP = join(process.cwd(), "app");

/** Every address the app has a page for, with an example for each [id]. */
function addresses(dir = APP): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "review-fixture" ? [] : addresses(path);
    if (entry.name !== "page.tsx") return [];
    const route = relative(APP, dir).split(sep).join("/");
    return [`/${route.replace(/\[[^\]]+\]/g, "one")}`];
  });
}

it("leaves the five tabs their workspace: the tab bar names them", () => {
  for (const tab of TAB_PLACES) expect(pagePlaceOf(tab)).toBeNull();
  expect(pagePlaceOf("/dashboard/")).toBeNull();
  expect(pagePlaceOf(null)).toBeNull();
});

it("leaves a call's report the bar it has", () => {
  expect(pagePlaceOf("/analysis/calls/one")).toBeNull();
  expect(pagePlaceOf("/analysis/sample")).toBeNull();
});

it("names the pages under Leads, one step above each", () => {
  expect(
    [
      "/leads/notes",
      "/leads/shelf",
      "/leads/summary",
      "/leads/alerts",
      "/leads/money",
      "/leads/products",
      "/prospects",
      "/outreach",
    ].map((path) => {
      const place = pagePlaceOf(path);
      return [place?.title, place?.up];
    }),
  ).toEqual([
    ["Notes", "/leads"],
    ["Archived", "/leads"],
    ["Today’s summary", "/leads"],
    ["Alerts", "/leads"],
    ["Money to collect", "/leads"],
    ["Products", "/leads"],
    ["Prospects", "/leads"],
    ["Outreach", "/leads"],
  ]);
});

it("takes the closest address: a page under another goes up to that one", () => {
  expect(pagePlaceOf("/coaching/guide")).toMatchObject({ up: "/coaching" });
  expect(pagePlaceOf("/coaching")).toMatchObject({ up: "/growth" });
  expect(pagePlaceOf("/prospects/one")).toMatchObject({ up: "/prospects" });
  expect(pagePlaceOf("/organisation/insights")).toMatchObject({
    title: "Insights",
    up: "/reports",
  });
  expect(pagePlaceOf("/organisation/people/one")).toMatchObject({
    up: "/settings/team",
  });
  // Revenue leakage says its own name, not the Results it sits under.
  expect(pagePlaceOf("/reports/leakage")).toMatchObject({
    title: "Revenue leakage",
    up: "/reports",
  });
  expect(pagePlaceOf("/reports/campaigns")).toMatchObject({
    title: "Campaigns",
    up: "/reports",
  });
  expect(pagePlaceOf("/reports/campaigns/tracking")).toMatchObject({
    title: "Is tracking working?",
    up: "/reports/campaigns",
  });
  // A name that only starts the same is another place.
  expect(pagePlaceOf("/reports-old")).toBeNull();
});

it("gives every page of the app a way back, except those with a head of their own", () => {
  // Pages outside the shell's bar: signing in, public pages, the plan page
  // with its own Back, addresses that only send you on, an open chat list.
  const ownHead =
    /^\/($|account|account-closed|apps|auth|billing|calls|chats|connect|contact|data-deletion|delivery|developers|login|performance|plans|pricing|privacy|provider-review|refunds|terms|testers|welcome)/;
  const left = addresses().filter(
    (path) =>
      !ownHead.test(path) &&
      !TAB_PLACES.some((tab) => tab === path) &&
      !path.startsWith("/analysis/calls/") &&
      path !== "/analysis/sample" &&
      pagePlaceOf(path) === null,
  );
  expect(left).toEqual([]);
});
