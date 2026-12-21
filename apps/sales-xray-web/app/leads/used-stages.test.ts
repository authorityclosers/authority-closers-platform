// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import { KEEP, noteStageUsed, usedMost } from "./used-stages";

// SX-KAVITA-1222 (Dipak, 22 Dec 2026): each seller's most used stages first,
// the full list unchanged. A fictional company's own stages.
const STAGES = [
  { step: "new", kind: "new" },
  { step: "open_leads", kind: "follow_up" },
  { step: "not_connected", kind: "not_connected" },
  { step: "interested", kind: "interested" },
  { step: "meeting_done", kind: "interested" },
  { step: "demo_done", kind: "interested" },
  { step: "won", kind: "won" },
  { step: "lost", kind: "lost" },
  { step: "junk", kind: "junk" },
];
const SELLER = "tenant-a:seller-1";
const steps = (items: { step: string }[]) => items.map((item) => item.step);
const use = (account: string, ...picks: [string, string][]) =>
  picks.forEach(([step, kind]) => noteStageUsed(account, step, kind));

beforeEach(() => window.localStorage.clear());

it("puts nothing on top before the seller has moved a lead", () => {
  expect(usedMost(SELLER, STAGES)).toEqual([]);
  expect(usedMost(null, STAGES)).toEqual([]);
});

it("orders by how often, then the latest, at most three", () => {
  use(
    SELLER,
    ["interested", "interested"],
    ["demo_done", "interested"],
    ["interested", "interested"],
    ["open_leads", "follow_up"],
    ["demo_done", "interested"],
    ["meeting_done", "interested"],
    ["interested", "interested"],
  );
  // Interested 3, Demo Done 2, then Open Leads and Meeting Done once each:
  // Meeting Done is the later of those two.
  expect(steps(usedMost(SELLER, STAGES))).toEqual([
    "interested",
    "demo_done",
    "meeting_done",
  ]);
  expect(steps(usedMost(SELLER, STAGES, 4))).toEqual([
    "interested",
    "demo_done",
    "meeting_done",
    "open_leads",
  ]);
});

it("never counts or shows a closing or unreached stage", () => {
  use(
    SELLER,
    ["lost", "lost"],
    ["lost", "lost"],
    ["junk", "junk"],
    ["won", "won"],
    ["not_connected", "not_connected"],
    ["new", "new"],
    ["demo_done", "interested"],
  );
  expect(steps(usedMost(SELLER, STAGES))).toEqual(["demo_done"]);
  // A stage the company has since made a closing one is left out too.
  const changed = STAGES.map((item) =>
    item.step === "demo_done" ? { ...item, kind: "won" } : item,
  );
  expect(usedMost(SELLER, changed)).toEqual([]);
});

it("keeps to this person in this workspace", () => {
  use(SELLER, ["demo_done", "interested"]);
  use("tenant-a:seller-2", ["open_leads", "follow_up"]);
  use("tenant-b:seller-1", ["interested", "interested"]);
  expect(steps(usedMost(SELLER, STAGES))).toEqual(["demo_done"]);
  expect(steps(usedMost("tenant-a:seller-2", STAGES))).toEqual(["open_leads"]);
  // Unknown who: nothing kept.
  noteStageUsed(null, "interested", "interested");
  expect(steps(usedMost(SELLER, STAGES))).toEqual(["demo_done"]);
});

it("follows a change: only the last moves count", () => {
  for (let i = 0; i < KEEP; i += 1) use(SELLER, ["open_leads", "follow_up"]);
  use(SELLER, ["demo_done", "interested"], ["demo_done", "interested"]);
  expect(steps(usedMost(SELLER, STAGES))).toEqual(["open_leads", "demo_done"]);
  for (let i = 0; i < KEEP; i += 1) use(SELLER, ["demo_done", "interested"]);
  expect(steps(usedMost(SELLER, STAGES))).toEqual(["demo_done"]);
});

it("shows only stages in the list it is given, each once", () => {
  use(SELLER, ["demo_done", "interested"], ["site_visit", "interested"]);
  const list = [
    { step: "demo_done", kind: "interested" },
    { step: "demo_done", kind: "interested" },
    { step: "interested", kind: "interested" },
  ];
  expect(steps(usedMost(SELLER, list))).toEqual(["demo_done"]);
});

it("reads nothing from a broken store", () => {
  window.localStorage.setItem(`sx-used-stages:${SELLER}`, "{not json");
  expect(usedMost(SELLER, STAGES)).toEqual([]);
  use(SELLER, ["demo_done", "interested"]);
  expect(steps(usedMost(SELLER, STAGES))).toEqual(["demo_done"]);
});
