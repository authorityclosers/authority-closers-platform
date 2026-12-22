import { expect, it } from "vitest";

import type { Effort, SideEffort } from "../performance/performance-client";
import { bothSides, otherSide, sideParam, teamDay } from "./home-side";

const day = (extra: Partial<SideEffort> = {}): SideEffort => ({
  attempted: 0,
  connected: 0,
  talk_seconds: 0,
  leads_attempted: 0,
  reached: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  worked_interested: 0,
  backlog: 0,
  eligible: 0,
  first_call_minutes: null,
  late: 0,
  missed_calls: 0,
  not_called_back: 0,
  ...extra,
});
const effort = (inbound: SideEffort, cold: SideEffort) =>
  ({ inbound, cold, sellers: [] }) as unknown as Effort;

it("adds the two lead types up, and asks for both by naming none", () => {
  const both = bothSides(
    day({ attempted: 12, connected: 6, unknown: 1, first_call_minutes: 8 }),
    day({ attempted: 5, connected: 1, eligible: 40 }),
  );
  expect(both).toMatchObject({
    attempted: 17,
    connected: 7,
    unknown: 1,
    eligible: 40,
    first_call_minutes: 8,
  });
  // An older server sends neither: still unknown, never a nought.
  expect(bothSides(day(), day()).missing_recordings).toBeUndefined();
  expect(sideParam("all")).toBe("");
  expect(sideParam("cold")).toBe("&side=cold");
});

it("shows one lead type's own day, and both together as All", () => {
  const read = effort(day({ attempted: 3 }), day({ attempted: 4 }));
  expect(teamDay(read, "inbound")?.attempted).toBe(3);
  expect(teamDay(read, "all")?.attempted).toBe(7);
  expect(teamDay(null, "all")).toBeNull();
});

it("names the other lead type only while it has leads to work", () => {
  const read = effort(day(), day({ eligible: 11 }));
  expect(otherSide("inbound", read)).toBe("cold");
  expect(otherSide("cold", read)).toBeNull();
  expect(otherSide("all", read)).toBeNull();
});
