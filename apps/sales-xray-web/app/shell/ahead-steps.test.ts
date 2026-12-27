import { afterEach, expect, it, vi } from "vitest";

import { listQuestion } from "../leads/list-cache";
import { AHEAD_MOST } from "./ahead";
import { aheadSteps } from "./ahead-steps";
import { keptNow, setKeptStoreForTests } from "./kept-data";

const OWNER = JSON.stringify(["asha", "s1", "demo-homes", "owner"]);
const SELLER = JSON.stringify(["ravi", "s2", "demo-homes", "member"]);
const names = (
  owner: string,
  role: "owner" | "member" | "viewer" | "finance",
) => aheadSteps(owner, role).map((step) => step.name);

afterEach(() => {
  vi.unstubAllGlobals();
  setKeptStoreForTests(null);
  localStorage.clear();
});

it("asks for nothing a role may not see", () => {
  const owner = names(OWNER, "owner");
  expect(owner).toContain("leakage:1:");
  expect(owner).toContain("results:sla");
  const seller = names(SELLER, "member");
  expect(seller).not.toContain("leakage:1:");
  expect(seller).not.toContain("results:sla");
  expect(seller.some((name) => name.includes('"team"'))).toBe(false);
  expect(seller.some((name) => name.startsWith("tasks:"))).toBe(true);
  // A viewer works no leads; who only pays sees none.
  expect(names(OWNER, "viewer").some((name) => name.startsWith("tasks:"))).toBe(
    false,
  );
  expect(names(OWNER, "finance")).toEqual(["ask:chats"]);
});

it("fits in one start, and leaves the counted reports out", () => {
  const steps = aheadSteps(OWNER, "owner");
  expect(steps.reduce((sum, step) => sum + step.reads, 0)).toBeLessThanOrEqual(
    AHEAD_MOST,
  );
  expect(names(OWNER, "owner")).not.toContain("results:pipeline");
  expect(names(OWNER, "owner")).not.toContain("results:performance");
});

it("reads the tabs' lists under the question the tabs ask", () => {
  const picked = listQuestion({
    scope: "team",
    stage: null,
    search: "",
    test: false,
    pipeline: null,
    // As a tap on the tab puts it together.
    more: { step: null, when: null, view: "follow_ups", side: "inbound" },
  });
  expect(names(OWNER, "owner")).toContain(`list:${picked}`);
});

it("keeps what it read for the screen, and drops what is refused", async () => {
  const answer = vi.fn(async () => Response.json({ months: ["2026-12"] }));
  vi.stubGlobal("fetch", answer);
  const months = () =>
    aheadSteps(OWNER, "owner").find((step) => step.name === "growth:months")!;
  await months().read(new AbortController().signal);
  expect(keptNow(OWNER, "growth:months")).toEqual(["2026-12"]);
  expect(months().age()).toBeLessThan(1_000);
  answer.mockResolvedValue(Response.json({}, { status: 403 }));
  await expect(
    months().read(new AbortController().signal),
  ).rejects.toMatchObject({ status: 403 });
  expect(keptNow(OWNER, "growth:months")).toBeNull();
});
