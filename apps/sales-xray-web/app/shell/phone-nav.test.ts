import { expect, it } from "vitest";

import { phoneTabFor, shellActiveFor } from "./phone-nav";

it("lights the phone tab from the address before the page settles", () => {
  // The old root loader said "analyse" on every route while loading.
  expect(phoneTabFor("/dashboard", "analyse")).toBe("dashboard");
  expect(phoneTabFor("/leads", "analyse")).toBe("leads");
  // The new map (owner, 22 Oct): pages that are not tabs light their place.
  expect(phoneTabFor("/prospects", "analyse")).toBe("leads");
  expect(phoneTabFor("/prospects/8f3c", "analyse")).toBe("leads");
  expect(phoneTabFor("/coaching", "analyse")).toBe("growth");
  expect(phoneTabFor(null, "coaching")).toBe("growth");
  expect(phoneTabFor("/organisation", "analyse")).toBe("dashboard");
  // Settings and Plans open from your avatar: no tab lights.
  expect(phoneTabFor("/account", undefined)).toBeNull();
  expect(phoneTabFor("/plans", undefined)).toBeNull();
  expect(phoneTabFor("/analysis/new", "dashboard")).toBe("new");
});

it("keeps the calls and a call's report under Reports", () => {
  expect(
    phoneTabFor(
      "/analysis/calls/0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10",
      "analyse",
    ),
  ).toBe("reports");
  expect(phoneTabFor("/analysis/calls", undefined)).toBe("reports");
  expect(phoneTabFor("/calls", undefined)).toBe("reports");
  expect(phoneTabFor("/reports", undefined)).toBe("reports");
});

it("keeps the same tab lit when Results opens a page (22 Dec 2026: Insights lit Home, Review none)", () => {
  expect(phoneTabFor("/organisation/insights", "analyse")).toBe("reports");
  expect(phoneTabFor("/review", undefined)).toBe("reports");
  expect(phoneTabFor("/review/figures", "review")).toBe("reports");
  expect(phoneTabFor(null, "insights")).toBe("reports");
  // The organisation's own page stays under Home.
  expect(phoneTabFor("/organisation", "organisation")).toBe("dashboard");
  // The review fixtures are pages of their own.
  expect(phoneTabFor("/review-fixture/shell", undefined)).toBeNull();
});

it("lights Ask Dipak on his library, whatever the page says (Dipak's spec, 13 Nov 2026)", () => {
  expect(phoneTabFor("/ask-dipak", "coaching")).toBe("ask");
  expect(phoneTabFor("/ask-dipak/", undefined)).toBe("ask");
  expect(phoneTabFor("/ask-dipaks", undefined)).toBeNull();
  // Its review fixture says "coaching" to the shell, and still lights Ask Dipak.
  expect(phoneTabFor("/review-fixture/ask-dipak", "coaching")).toBe("ask");
  // On a computer it has a row of its own (22 Dec 2026: it lit Coaching's).
  expect(shellActiveFor("/ask-dipak", "coaching")).toBe("ask");
});

it("lights Growth for My Growth and Coaching (Dipak's handoff, 31 Oct 2026)", () => {
  expect(phoneTabFor("/growth", undefined)).toBe("growth");
  expect(phoneTabFor("/growth/analytics", "analyse")).toBe("growth");
  expect(phoneTabFor("/performance", undefined)).toBe("growth");
  expect(phoneTabFor("/coaching", undefined)).toBe("growth");
  expect(phoneTabFor("/growthy", undefined)).toBeNull();
  // And its own row on a computer, where it lit nothing.
  expect(shellActiveFor("/growth", "review")).toBe("growth");
  expect(shellActiveFor("/performance", "analyse")).toBe("growth");
});

it("moves a just-analysed call from New to Reports once its report shows", () => {
  expect(phoneTabFor("/analysis/new", "analyse")).toBe("new");
  expect(phoneTabFor("/analysis/new", "calls")).toBe("reports");
  expect(shellActiveFor("/analysis/new", "calls")).toBe("calls");
});

it("falls back to the page's own section where the address is shared", () => {
  expect(phoneTabFor("/", "analyse")).toBe("new");
  expect(phoneTabFor("/sales-xray", "calls")).toBe("reports");
  expect(phoneTabFor(null, "organisation")).toBe("dashboard");
  expect(phoneTabFor("/", undefined)).toBeNull();
  // A path that merely starts with a section name is not that section.
  expect(phoneTabFor("/dashboards", undefined)).toBeNull();
});

it("lights the desktop rail icon from the address too", () => {
  // Coaching's page leaves the shell at its New analysis default.
  expect(shellActiveFor("/coaching", "analyse")).toBe("coaching");
  expect(shellActiveFor("/organisation", "analyse")).toBe("organisation");
  expect(shellActiveFor("/account", "analyse")).toBe("account");
  expect(shellActiveFor("/analysis/calls/0b6e", "analyse")).toBe("calls");
  expect(shellActiveFor("/analysis/new", "dashboard")).toBe("analyse");
  expect(shellActiveFor("/", "dashboard")).toBe("dashboard");
  expect(shellActiveFor(null, "prospects")).toBe("prospects");
});

it("keeps Chats under Leads on phones and its own rail icon (Dipak's handoff)", () => {
  expect(phoneTabFor("/chats", "analyse")).toBe("leads");
  expect(phoneTabFor(null, "chats")).toBe("leads");
  expect(shellActiveFor("/chats", "analyse")).toBe("chats");
  expect(phoneTabFor("/chatsroom", undefined)).toBeNull();
});

it("lights the account entry on every Settings page, loading or not", () => {
  expect(shellActiveFor("/settings", "analyse")).toBe("account");
  expect(shellActiveFor("/settings/apps", "analyse")).toBe("account");
  expect(phoneTabFor("/settings/team", undefined)).toBeNull();
});
