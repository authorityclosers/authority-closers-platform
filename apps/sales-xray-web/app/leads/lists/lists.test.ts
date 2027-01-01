import { expect, it } from "vitest";

import { eventText } from "../event-text";
import type { LeadEvent } from "../leads-client";
import {
  addWords,
  counted,
  emptyListWords,
  LIST_VIEWS,
  listsOf,
  many,
  noReplyYet,
  otherLists,
  purposeOf,
  salesNumbersWords,
  salesOnly,
  stageAside,
  stageInRow,
  viewsKept,
  waitingLine,
  type ListCount,
} from "./lists";

const list = (extra: Partial<ListCount> = {}): ListCount => ({
  key: "creators",
  name: "Partners",
  purpose: "partners",
  word: "creator",
  leads: 3,
  ...extra,
});

it("counts an unknown or missing purpose as Sales", () => {
  expect(purposeOf(undefined)).toBe("sales");
  expect(purposeOf("something new")).toBe("sales");
  expect(purposeOf("experts")).toBe("experts");
});

it("uses the list's own word, for one and for many", () => {
  expect(addWords(null)).toBe("Add lead");
  expect(addWords({ word: "printer" })).toBe("Add printer");
  expect(["creator", "agency", "coach", "day"].map(many)).toEqual([
    "creators",
    "agencies",
    "coaches",
    "days",
  ]);
  expect(counted(1, "creator")).toBe("1 creator");
  expect(counted(120400, "creator")).toBe("1,20,400 creators");
});

it("never says Interested, Won or call in a list that does not sell", () => {
  const words = [
    ...LIST_VIEWS.map((view) => view.label),
    ...LIST_VIEWS.flatMap((view) =>
      Object.values(emptyListWords(view.key, "creator")),
    ),
  ].join(" ");
  expect(words).toContain("To contact today");
  expect(words).not.toMatch(/interested|won|call|₹|lead/i);
});

it("shows other lists only when there are any", () => {
  expect(otherLists(undefined)).toEqual([]);
  expect(otherLists([list({ key: null, purpose: "sales" })])).toEqual([]);
  expect(otherLists([list()])).toHaveLength(1);
  type Item = Parameters<typeof listsOf>[0][number];
  const main: Item = { key: "main", name: "Sales", main: true };
  const second: Item = { key: "second", name: "Renewals" };
  const other: Item = {
    key: "creators",
    name: "Partners",
    purpose: "partners",
  };
  expect(listsOf([main, second])).toEqual([]);
  expect(listsOf([other, main])).toEqual([
    { key: null, name: "Sales" },
    { key: "creators", name: "Partners" },
  ]);
  // The very same answer when nothing is left out.
  const plain = { pipelines: [main, second] };
  expect(salesOnly(plain)).toBe(plain);
  expect(salesOnly({ pipelines: [main, other] })?.pipelines).toEqual([main]);
});

it("keeps Sales' last view where it always was", () => {
  expect(viewsKept("person")).toBe("person");
  expect(viewsKept("person", "creators")).toBe("person:creators");
});

it("says who waits before what is late, and nothing at zero", () => {
  expect(waitingLine(list({ waiting: 6, late: 2 }))).toBe(
    "6 waiting for your reply",
  );
  expect(waitingLine(list({ late: 2 }))).toBe("2 late");
  expect(waitingLine(list())).toBeNull();
});

it("shows a letter nobody answered as contacted, not as interest", () => {
  const sent = {
    no_reply: true,
    stage: "interested",
    stage_label: "Proposal sent",
  };
  expect(noReplyYet(sent)).toBe(true);
  expect(stageInRow(sent, "Proposal sent")).toBe(
    "Proposal sent · no reply yet",
  );
  // They answered, or a person says they are keen: the stage stands.
  expect(noReplyYet({ ...sent, no_reply: false })).toBe(false);
  expect(noReplyYet({ ...sent, stage_label: "Interested" })).toBe(false);
  expect(noReplyYet({ ...sent, stage: "won" })).toBe(false);
});

it("names a row's list only where another one is on screen", () => {
  const row = {
    list: list() as never,
    stage: "follow_up",
    stage_label: "Asked",
  };
  expect(stageInRow(row, "Asked", null)).toBe("Partners · Asked");
  expect(stageInRow(row, "Asked", "creators")).toBe("Asked");
  expect(stageInRow({ ...row, list: null }, "Asked")).toBe("Asked");
  expect(stageAside(row)).toBe("Partners");
  expect(stageAside(row, "creators")).toBeNull();
});

it("keeps a move and a click to pay in the lead's history, in plain words", () => {
  const event = (extra: object) =>
    ({
      kind: "stage",
      at: "2026-12-26T06:30:00Z",
      actor_name: "Nisha Example",
      ...extra,
    }) as LeadEvent;
  expect(
    eventText(
      event({
        action: "move",
        move_source: "list_move",
        stage_label: "Partners · Asked",
        from_label: "Sales · New",
      }),
    ),
  ).toEqual({
    title: "Nisha Example moved this lead to Partners · Asked",
    detail: "It was in Sales · New",
  });
  expect(eventText(event({ kind: "edited", signal: "pay_click" }))).toEqual({
    title: "Clicked to pay",
  });
});

it("says what leaves the sales numbers, with the amount of what was won", () => {
  expect(salesNumbersWords({ leaving: 1 })).toEqual([
    "1 person will leave your sales numbers.",
  ]);
  expect(salesNumbersWords({ leaving: 12, won: 1, amount: 4200 })).toEqual([
    "12 people will leave your sales numbers.",
    "1 won deal, ₹4,200, will leave your revenue.",
  ]);
  expect(salesNumbersWords({ joining: 2, won: 2, amount: 900 })).toEqual([
    "2 people will join your sales numbers.",
    "2 won deals, ₹900, will join your revenue.",
  ]);
  expect(salesNumbersWords({})).toEqual([]);
});
