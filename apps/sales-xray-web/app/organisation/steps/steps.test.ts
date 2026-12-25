import { expect, it } from "vitest";

import { placeOf, screenHref, TEAM_PATH, teamHref, upOf } from "./address";
import { openWords } from "./company-screens";
import { parseOwners } from "./owners-client";
import {
  firstOf,
  buildPeople,
  holidaysAhead,
  nameFromEmail,
  needing,
  needWords,
  sharesWith,
} from "./people";
import { awayChoices } from "./person-screens";
import { ownersShot, riseShot, teamShot, type Standing } from "./shots";
import { monthWords } from "./team-screens";
import type { OrgMember, OrgRole } from "../organisation-api";
import type { TeamRow } from "../team/team-rows";

const id = (n: number) =>
  `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;

const member = (n: number, name: string | null, role: OrgRole) =>
  ({
    personId: id(n),
    name,
    email: `person.${"abcdef"[n]}xy@example.com`,
    role,
    status: "active",
  }) as unknown as OrgMember;
const row = (n: number, over: Partial<TeamRow>) =>
  ({
    personId: id(n),
    calls: 5,
    late: 0,
    needs: [],
    onLeave: false,
    status: "",
    target: null,
    ...over,
  }) as unknown as TeamRow;

it("gives every screen an address, and reads it back", () => {
  expect(teamHref()).toBe(TEAM_PATH);
  expect(teamHref("month")).toBe(`${TEAM_PATH}?tab=month`);
  const href = screenHref("owner-done", `${id(1)}|3`);
  expect(placeOf(new URLSearchParams(href.split("?")[1]))).toEqual({
    tab: "today",
    screen: "owner-done",
    who: `${id(1)}|3`,
  });
  // Something no longer known opens Today, never an error.
  expect(placeOf(new URLSearchParams("tab=x&do=nothing"))).toEqual({
    tab: "today",
    screen: null,
    who: null,
  });
  expect(upOf({ tab: "today", screen: "leave", who: id(1) })).toBe(
    screenHref("person", id(1)),
  );
});

it("reads the owners, and refuses an answer that is not one", () => {
  const read = parseOwners({
    owners: [
      { person_id: id(1), name: "asha more", you: true, since: null },
      { person_id: id(2), name: null, you: false, closing: true },
    ],
    can_add: true,
    can_step_down: false,
    why_not: "only_owner",
  });
  expect(read.owners.map((owner) => [owner.name, owner.closing])).toEqual([
    ["Asha More", false],
    [null, true],
  ]);
  expect(read.whyNot).toBe("only_owner");
  expect(() => parseOwners({ owners: [] })).toThrow();
  expect(() =>
    parseOwners({ owners: [{}], can_add: true, can_step_down: true }),
  ).toThrow();
});

it("puts each person on their step, owners first, and says what they need", () => {
  const people = buildPeople({
    members: [
      member(1, "Late Person", "member"),
      member(2, "New Person", "member"),
      member(3, "Second Owner", "owner"),
      member(4, "First Owner", "owner"),
      member(5, null, "finance"),
    ],
    rows: [
      row(1, { late: 14 }),
      row(2, { calls: 0, needs: ["no_calls"] as TeamRow["needs"] }),
    ],
    away: [],
    photos: {},
    me: id(4),
  });
  expect(people.map((person) => person.id).slice(0, 2)).toEqual([id(4), id(3)]);
  expect(people.find((person) => person.id === id(5))?.stands).toBe(false);
  expect(needing(people).map(needWords)).toEqual([
    "New has not started",
    "Late has 14 late follow-ups",
  ]);
});

it("makes a name of an address only when it holds one", () => {
  expect(nameFromEmail("asha.more@example.com")).toBe("Asha More");
  expect(nameFromEmail("x1@example.com")).toBe("");
});

it("keeps ten leads ten, whatever one person's part is", () => {
  const parts = [
    { id: "a", share: 40 },
    { id: "b", share: 30 },
    { id: "c", share: 30 },
  ];
  for (let part = 0; part <= 10; part += 1) {
    const shares = sharesWith(parts, "a", part);
    expect(shares.a).toBe(part * 10);
    expect(Object.values(shares).reduce((sum, n) => sum + n, 0)).toBe(100);
  }
  expect(sharesWith([{ id: "a", share: 10 }], "a", 3)).toEqual({ a: 100 });
});

it("offers each day away once", () => {
  // A Saturday: the day after tomorrow is Monday, and is called so.
  expect(awayChoices("2026-12-26").map((choice) => choice.label)).toEqual([
    "Tomorrow",
    "Monday",
  ]);
  // A Sunday: tomorrow is Monday already.
  expect(awayChoices("2026-12-27").map((choice) => choice.label)).toEqual([
    "Tomorrow",
    "The day after",
    "Next Monday",
  ]);
  for (let day = 20; day <= 27; day += 1) {
    const ends = awayChoices(`2026-12-${day}`).map((choice) => choice.ends);
    expect(new Set(ends).size).toBe(ends.length);
  }
});

it("says the hours, the month and the next holidays plainly", () => {
  const hours = {
    set: true,
    days: [0, 1, 2, 3, 4, 5],
    start: "10:00",
    end: "19:00",
    lunch: null,
    pause: true,
  } as unknown as Parameters<typeof openWords>[0];
  expect(openWords(hours, "2026-12-26")).toBe("Open until 7 pm today");
  expect(openWords(hours, "2026-12-27")).toBe("Closed today");
  expect(monthWords({ won: 0, target: null }, "2026-12-31").sub).toBe(
    "No target is set.",
  );
  expect(monthWords({ won: 10, target: 10 }, "2026-12-31")).toMatchObject({
    title: "The target is done",
  });
  expect(monthWords({ won: 1, target: 10 }, "2026-12-31").sub).toContain(
    "the last day",
  );
  expect(holidaysAhead("2026-12-26")[0]).toEqual({
    name: "Republic Day",
    day: "2027-01-26",
  });
});

const standing = (count: number): Standing[] =>
  Array.from({ length: count }, (_, n) => ({
    id: id(n),
    name: `Person ${n}`,
    step: n === 0 ? 2 : n < 4 ? 1 : 0,
    st: "ok",
    tone: "info",
    line: "",
    photo: null,
    you: n === 0,
  })) as unknown as Standing[];

it("shows a team of forty and a team of one", () => {
  for (const wide of [false, true]) {
    expect(teamShot(standing(1), wide).plates.length).toBeGreaterThan(0);
    // Three who need help stand large; the small ones fill three rows.
    const many = teamShot(standing(40), wide);
    const ids = many.plates.map((plate) => plate.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(1 + 3 + 33);
    // Whoever does not fit is in the number beside the step.
    expect(many.counts).toEqual(["36", "3", "1"]);
    expect(ownersShot(standing(5), wide).plates).toHaveLength(1);
  }
});

it("lifts a person as the company's name is typed", () => {
  const people = standing(6);
  const at = (part: number) =>
    riseShot(people, people[5], part, false, false).plates.find(
      (plate) => plate.id === people[5].id,
    )!;
  expect(JSON.stringify(at(0))).not.toBe(JSON.stringify(at(1)));
});

it("keeps the names of a full row apart", () => {
  for (const count of [7, 8, 9, 10]) {
    const row = teamShot(standing(count), false)
      .plates.filter((plate) => plate.y < 1 && !plate.mini)
      .sort((a, b) => a.x - b.x);
    expect(row).toHaveLength(count - 4);
    row.slice(1).forEach((plate, at) => {
      const half = (one: typeof plate) => (one.w * (one.s ?? 1)) / 2;
      expect(row[at].x + half(row[at])).toBeLessThan(plate.x - half(plate));
    });
  }
});

it("calls nobody by a title alone", () => {
  expect(firstOf("Dr. Anjali Rao")).toBe("Dr. Anjali");
  expect(firstOf(" Rohit  Pawar ")).toBe("Rohit");
  expect(firstOf("A. Khan")).toBe("A.");
  expect(firstOf("Asha")).toBe("Asha");
});
