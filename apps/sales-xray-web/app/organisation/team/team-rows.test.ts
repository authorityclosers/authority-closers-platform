import { describe, expect, it } from "vitest";

import type { SellerTargets } from "../../leads/team-engine-client";
import type { Team } from "../../leads/leads-client";
import type {
  Effort,
  SellerEffort,
  SideEffort,
} from "../../performance/performance-client";
import { teamGroups, teamRows, teamTotals, workMinutes } from "./team-rows";

/** Wednesday 23 Dec 2026, 3 pm in India. */
const NOW = Date.parse("2026-12-23T15:00:00+05:30");

const side = (over: Partial<SideEffort> = {}): SideEffort => ({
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
  ...over,
});

const seller = (
  id: string,
  calls = 0,
  over: Partial<SellerEffort> & { late?: number; cold?: SideEffort } = {},
): SellerEffort => ({
  person_id: id,
  name: `Seller ${id}`,
  inbound: side({
    attempted: calls,
    connected: Math.floor(calls / 2),
    late: over.late ?? 0,
  }),
  cold: side(),
  breaks: [],
  unplanned_break_minutes: 0,
  first_call_at: calls ? "2026-12-23T10:05:00+05:30" : null,
  last_call_at: calls ? "2026-12-23T14:50:00+05:30" : null,
  tasks_late: 0,
  missing_recordings: 0,
  ...over,
});

const effortOf = (sellers: SellerEffort[]): Effort => ({
  days: 1,
  start: "2026-12-23",
  end: "2026-12-23",
  team: true,
  sellers,
  inbound: side(),
  cold: side(),
  missing_recordings: 0,
});

const teamOf = (ids: string[], away: string[] = []) =>
  ({
    reps: ids.map((id) => ({ person_id: id, on_leave: away.includes(id) })),
    settings: { work_hours: null },
  }) as unknown as Team;

const target = (
  id: string,
  value: number,
  done: number,
  behind = false,
): SellerTargets => ({
  person_id: id,
  targets: [{ metric: "calls", period: "day", value }],
  progress: [
    {
      metric: "calls",
      period: "day",
      target: value,
      done,
      pace: 0.5,
      expected: value / 2,
      behind,
      short: 0,
    },
  ],
});

const rowsOf = (
  sellers: SellerEffort[],
  targets: SellerTargets[] = [],
  now = NOW,
  away: string[] = [],
) =>
  teamRows({
    effort: effortOf(sellers),
    team: teamOf(
      sellers.map((item) => item.person_id),
      away,
    ),
    targets,
    now,
  });

describe("the team's rows", () => {
  it("counts a seller's calls as Home does: Inbound and Cold together", () => {
    const [row] = rowsOf([
      seller("a", 6, { cold: side({ attempted: 4, connected: 1 }) }),
    ]);
    expect(row).toMatchObject({ calls: 10, talked: 4, target: null });
  });

  it("puts who needs help first and people on leave last", () => {
    const rows = rowsOf(
      [
        seller("fine", 30),
        seller("away"),
        seller("late", 25, { late: 4 }),
        seller("none"),
        seller("behind", 5),
        seller("quiet", 12, { last_call_at: "2026-12-23T11:20:00+05:30" }),
      ],
      [target("behind", 40, 5, true)],
      NOW,
      ["away"],
    );
    expect(rows.map((row) => row.personId)).toEqual([
      "none",
      "behind",
      "quiet",
      "late",
      "fine",
      "away",
    ]);
    expect(rows.map((row) => row.status)).toEqual([
      "No calls yet today",
      "Last call 2:50 pm",
      "No call since 11:20 am",
      "Last call 2:50 pm",
      "Last call 2:50 pm",
      "On leave",
    ]);
    expect(teamGroups(rows).map((group) => group.rows.length)).toEqual([
      4, 1, 1,
    ]);
  });

  it("asks nobody for calls before work, after it, or on a day off", () => {
    for (const at of [
      "2026-12-23T09:30:00+05:30",
      "2026-12-23T10:20:00+05:30",
      "2026-12-23T20:00:00+05:30",
      "2026-12-27T15:00:00+05:30",
    ])
      expect(rowsOf([seller("a")], [], Date.parse(at))[0].needs).toEqual([]);
    expect(workMinutes(null, NOW)).toBe(300);
  });

  it("leaves a seller who has done the day's target in peace", () => {
    const [row] = rowsOf(
      [seller("a", 41, { last_call_at: "2026-12-23T12:00:00+05:30" })],
      [target("a", 40, 41)],
    );
    expect(row.needs).toEqual([]);
  });

  it("leaves out somebody who left, though Home still counts their calls", () => {
    const rows = teamRows({
      effort: effortOf([seller("here", 3), seller("gone", 9)]),
      team: teamOf(["here"]),
      targets: [],
      now: NOW,
    });
    expect(rows.map((row) => row.personId)).toEqual(["here"]);
  });

  it("compares the target only with the calls of those who have one", () => {
    const rows = rowsOf(
      [seller("a", 20), seller("b", 30), seller("c")],
      [target("a", 40, 20), target("c", 40, 0)],
      NOW,
      ["c"],
    );
    expect(teamTotals(rows)).toMatchObject({
      calls: 50,
      aimedCalls: 20,
      target: 40,
    });
  });

  it("holds 1, 3, 15 and 60 people, and a team nobody has joined", () => {
    for (const size of [0, 1, 3, 15, 60])
      expect(
        rowsOf(Array.from({ length: size }, (_, i) => seller(String(i), i))),
      ).toHaveLength(size);
    expect(teamGroups([])).toEqual([]);
  });
});

it("says Day off on a day without work, and the last call to whoever worked", () => {
  const rows = teamRows({
    effort: effortOf([seller("a"), seller("b", 3)]),
    team: teamOf(["a", "b"]),
    targets: [],
    now: Date.parse("2026-12-27T15:00:00+05:30"),
  });
  const said = Object.fromEntries(
    rows.map((row) => [row.personId, row.status]),
  );
  expect(said.a).toBe("Day off");
  expect(said.b).toContain("Last call");
});
