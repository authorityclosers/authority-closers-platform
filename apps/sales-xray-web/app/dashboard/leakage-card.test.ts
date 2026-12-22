import { expect, it } from "vitest";
import {
  arcs,
  CLOSE_RATE,
  DEFAULT_DEAL,
  leakage,
  ringSize,
  standardStages,
} from "./leakage-card";

// Owner's order from the Dipak call (18 Dec 2026): revenue at risk =
// not connected × close rate × a typical deal, an estimate; Dipak's example
// sets the defaults, 5 wins per 100 and ₹1 lakh a win.
it("estimates revenue at risk from the not-connected leads with Dipak's defaults", () => {
  expect(CLOSE_RATE).toBe(0.05);
  expect(DEFAULT_DEAL).toBe(100_000);
  const shown = leakage(
    {
      new: 20,
      not_connected: 100,
      follow_up: 12,
      interested: 7,
      won: 3,
      lost: 4,
    },
    5,
    null,
  );
  expect(shown).toEqual({
    total: 151,
    followUp: 12,
    interested: 7,
    notConnected: 100,
    deal: 100_000,
    atRisk: 500_000,
  });
});

it("uses the workspace's typical deal when it is set, and never goes negative", () => {
  const shown = leakage({ not_connected: 10, follow_up: -2 }, 0, 50_000);
  expect(shown.deal).toBe(50_000);
  expect(shown.atRisk).toBe(25_000);
  expect(shown.followUp).toBe(0);
  expect(leakage({}, 0, 0).deal).toBe(DEFAULT_DEAL);
  expect(leakage({}, 0, undefined).total).toBe(0);
});

it("knows a workspace with its own stages, so the card can stay away instead of showing 0", () => {
  expect(standardStages({ new: 3, not_connected: 2, won: 1 })).toBe(true);
  expect(standardStages({})).toBe(true);
  expect(standardStages({ contacted: 4, demo_booked: 2 })).toBe(false);
});

it("steps the amount down before it reaches its ring", () => {
  expect(ringSize("₹0")).toBeUndefined();
  expect(ringSize("₹45 L")).toBeUndefined();
  expect(ringSize("₹5,000")).toBe("mid");
  expect(ringSize("₹45,000")).toBe("long");
  expect(ringSize("₹12.5 L")).toBe("long");
  expect(ringSize("₹12.35 Cr")).toBe("long");
});

it("splits the ring between the sides, and closes it when only one has leads", () => {
  expect(arcs(0, 0)).toEqual([0, 0]);
  expect(arcs(8, 0)).toEqual([100, 0]);
  expect(arcs(0, 8)).toEqual([0, 100]);
  const [inbound, cold] = arcs(3, 1);
  expect(inbound / cold).toBeCloseTo(3);
  // A side with very few leads is still seen.
  expect(arcs(1, 5000)[0]).toBeGreaterThanOrEqual(1);
  expect(arcs(5000, 1)[1]).toBeGreaterThanOrEqual(1);
});
