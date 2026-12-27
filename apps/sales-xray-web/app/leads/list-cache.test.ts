// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import {
  cachedLeadData,
  rememberLeadData,
  cachedLeadPage,
  lastListAsked,
  listOpened,
  listQuestion,
  readFirstLeads,
  preloadFirstLeads,
} from "./list-cache";
import { readLeads, type LeadPage } from "./leads-client";
import { forgetLeadData, LEADS_CACHE_SLOT } from "./list-cache-slot";
vi.mock("./leads-client", () => ({ readLeads: vi.fn() }));
const identity = JSON.stringify([
  "fictional-person",
  "fictional-session",
  "cedar",
]);
const ask = { scope: "team" as const, stage: "open" };
const page: LeadPage = {
  leads: [],
  total: 2000,
  next_offset: 50,
  stage_counts: { new: 2000 },
};
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.mocked(readLeads).mockReset();
});
it("keeps the last first page across reloads, but never across a person, session, workspace or filter", async () => {
  vi.mocked(readLeads).mockResolvedValue(page);
  await readFirstLeads(identity, ask);
  expect(cachedLeadPage(identity, ask)).toEqual(page);
  for (const other of [
    ["another-person", "fictional-session", "cedar"],
    ["fictional-person", "another-session", "cedar"],
    ["fictional-person", "fictional-session", "maple"],
  ])
    expect(cachedLeadPage(JSON.stringify(other), ask)).toBeNull();
  expect(cachedLeadPage(identity, { ...ask, stage: "won" })).toBeNull();
  expect(
    cachedLeadPage(identity, { ...ask, owner: "another-seller" }),
  ).toBeNull();
  expect(cachedLeadPage(identity, { ...ask, pipeline: "partner" })).toBeNull();
  expect(cachedLeadPage(null, ask)).toBeNull();
});
it("shares the warm-up with the list even when it finishes before the desk", async () => {
  vi.mocked(readLeads).mockResolvedValue(page);
  preloadFirstLeads(identity, ask);
  await Promise.resolve();
  await Promise.resolve();
  expect(await readFirstLeads(identity, ask)).toEqual(page);
  expect(readLeads).toHaveBeenCalledTimes(1);
  await readFirstLeads(identity, ask);
  expect(readLeads).toHaveBeenCalledTimes(2); // A later refresh revalidates.
});
it("keeps a day on this device and bounds storage to six answers", () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  for (let n = 0; n < 8; n++) rememberLeadData(identity, `question-${n}`, n);
  expect(cachedLeadData(identity, "question-0")).toBeNull();
  expect(cachedLeadData(identity, "question-7")).toBe(7);
  // A new tab or the next launch of the phone app (fresh tab storage).
  sessionStorage.clear();
  vi.mocked(Date.now).mockReturnValue(1000 + 23 * 60 * 60_000);
  expect(cachedLeadData(identity, "question-7")).toBe(7);
  vi.mocked(Date.now).mockReturnValue(1001 + 24 * 60 * 60_000);
  expect(cachedLeadData(identity, "question-7")).toBeNull();
});
it("keeps one identity's leads only, and forgets them on sign-out", () => {
  rememberLeadData(identity, "question", "cedar's");
  const other = JSON.stringify(["another-person", "another-session", "maple"]);
  rememberLeadData(other, "question", "maple's");
  expect(cachedLeadData(identity, "question")).toBeNull();
  expect(localStorage.getItem("sx:leads-cache:v1")).not.toContain("cedar's");
  expect(cachedLeadData(other, "question")).toBe("maple's");
  forgetLeadData();
  expect(cachedLeadData(other, "question")).toBeNull();
  expect(localStorage.getItem("sx:leads-cache:v1")).toBeNull();
});
it("ignores malformed or refused storage and still reads the network", async () => {
  localStorage.setItem("sx:leads-cache:v1", "not-json");
  expect(cachedLeadData(identity, "anything")).toBeNull();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.mocked(readLeads).mockResolvedValue(page);
  expect(await readFirstLeads(identity, ask)).toEqual(page);
});

it("revalidates an abandoned warm-up instead of serving it on a later visit", async () => {
  vi.spyOn(Date, "now").mockReturnValue(1000);
  vi.mocked(readLeads).mockResolvedValue(page);
  preloadFirstLeads(identity, ask);
  await Promise.resolve();
  await Promise.resolve();
  vi.mocked(Date.now).mockReturnValue(11001);
  await readFirstLeads(identity, ask);
  expect(readLeads).toHaveBeenCalledTimes(2);
});

it("keeps no search, whatever was found", async () => {
  vi.mocked(readLeads).mockResolvedValue(page);
  await readFirstLeads(identity, { ...ask, search: "ravi" });
  expect(cachedLeadPage(identity, { ...ask, search: "ravi" })).toBeNull();
  expect(localStorage.length).toBe(0);
});
it("lets one list go when it is no longer theirs, not on a bad line", async () => {
  vi.mocked(readLeads).mockResolvedValue(page);
  await readFirstLeads(identity, ask);
  vi.mocked(readLeads).mockRejectedValue({ status: 503 });
  await expect(readFirstLeads(identity, ask)).rejects.toBeTruthy();
  expect(cachedLeadPage(identity, ask)).toEqual(page);
  vi.mocked(readLeads).mockRejectedValue({ status: 403 });
  await expect(readFirstLeads(identity, ask)).rejects.toBeTruthy();
  expect(cachedLeadPage(identity, ask)).toBeNull();
});
it("has one place for the same list, however it was asked for", () => {
  const more = { side: "inbound", view: "all" } as const;
  expect(
    listQuestion({
      ...ask,
      more: { step: null, view: "all", side: "inbound" },
    }),
  ).toBe(listQuestion({ ...ask, more }));
  expect(listQuestion({ ...ask, more: { ...more, view: "to_call" } })).not.toBe(
    listQuestion({ ...ask, more }),
  );
});
it("knows the list opened last, and none opened from elsewhere", async () => {
  vi.mocked(readLeads).mockResolvedValue(page);
  const more = { side: "cold", view: "follow_ups" } as const;
  expect(lastListAsked(identity)).toBeNull();
  listOpened(identity, { scope: "team", more });
  await readFirstLeads(identity, { scope: "team", more });
  expect(lastListAsked(identity)).toEqual({ scope: "team", more });
  // Read by the app, not opened by the person; a search is kept nowhere.
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1_000);
  await readFirstLeads(identity, {
    scope: "team",
    more: { ...more, view: "all" },
  });
  listOpened(identity, { scope: "team", more, search: "ravi" });
  expect(lastListAsked(identity)).toEqual({ scope: "team", more });
  expect(localStorage.getItem(LEADS_CACHE_SLOT)).not.toContain("ravi");
  // Nor is it the one to go when others need the room.
  for (let n = 0; n < 8; n++) rememberLeadData(identity, `question-${n}`, n);
  expect(cachedLeadPage(identity, { scope: "team", more })).toEqual(page);
  listOpened(identity, { scope: "team", owner: "ravi", more });
  expect(lastListAsked(identity)).toBeNull();
});
