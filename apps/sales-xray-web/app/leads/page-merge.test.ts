import { expect, it } from "vitest";

import {
  pagesOnScreen,
  refreshedRows,
  rowsOnScreen,
  withoutRepeats,
} from "./page-merge";

// Owner's bug report (31 Oct 2026): leads repeated after the first page.
const row = (id: string) => ({ lead_id: id, name: `Fictional ${id}` });

it("adds a page's leads once, in the order shown", () => {
  const first = ["a", "b", "c"].map(row);
  const next = ["c", "d", "d", "e"].map(row);
  expect(withoutRepeats(first, next).map((item) => item.lead_id)).toEqual([
    "a",
    "b",
    "c",
    "d",
    "e",
  ]);
  expect(withoutRepeats([], first)).toEqual(first);
});

it("pages through 1,000 leads whose pages overlap, each lead once", () => {
  const all = Array.from({ length: 1000 }, (_, n) => row(`lead-${n}`));
  let shown: ReturnType<typeof row>[] = [];
  // Pages of 50, each repeating the last 5 leads of the page before.
  for (let start = 0; start < all.length; start += 45)
    shown = withoutRepeats(shown, all.slice(start, start + 50));
  expect(shown).toHaveLength(1000);
  expect(new Set(shown.map((item) => item.lead_id)).size).toBe(1000);
  expect(shown.map((item) => item.lead_id)).toEqual(
    all.map((item) => item.lead_id),
  );
});

const lead = (id: string, revision = 1) => ({ lead_id: id, revision });
const ids = (rows: { lead_id: string }[]) => rows.map((item) => item.lead_id);
const names = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, n) => `lead-${from + n}`);

it("knows the pages on screen from where a long list stands", () => {
  // 200 rows of 72 px, the list's top 7200 px above a 800 px screen.
  const shown = rowsOnScreen({ top: -7200, height: 14400 }, 200, 800);
  expect(shown).toEqual({ from: 100, to: 112 });
  expect(pagesOnScreen(shown, 50)).toEqual([2]);
  // Across two pages, both; at the top only the first, which is read anyway.
  expect(
    pagesOnScreen(rowsOnScreen({ top: -6900, height: 14400 }, 200, 800), 50),
  ).toEqual([1, 2]);
  expect(
    pagesOnScreen(rowsOnScreen({ top: 120, height: 14400 }, 200, 800), 50),
  ).toEqual([]);
  // A list that can't be measured asks for its first page only.
  expect(
    pagesOnScreen(rowsOnScreen({ top: 0, height: 0 }, 200, 800), 50),
  ).toEqual([]);
});

it("keeps the pages scrolled past, with what was read again put in its place", () => {
  const before = names(0, 150).map((id) => lead(id));
  // A new lead on top pushes one lead of the first page onto the second.
  const first = [lead("new"), ...names(0, 49).map((id) => lead(id, 2))];
  const third = names(99, 149).map((id) => lead(id, 2));
  const rows = refreshedRows(
    before,
    50,
    new Map([
      [0, first],
      [2, third],
    ]),
  );
  expect(ids(rows)).toEqual(["new", ...names(0, 150)]);
  expect(rows.find((item) => item.lead_id === "lead-10")?.revision).toBe(2);
  expect(rows.find((item) => item.lead_id === "lead-60")?.revision).toBe(1);
  expect(rows.find((item) => item.lead_id === "lead-120")?.revision).toBe(2);
});

it("lets a lead that left a page read again go, and moves one that jumped up", () => {
  const before = names(0, 100).map((id) => lead(id));
  // lead-3 is gone; lead-70 was called and now stands first.
  const first = [
    lead("lead-70", 2),
    ...names(0, 50)
      .filter((id) => id !== "lead-3")
      .map((id) => lead(id)),
  ];
  const rows = refreshedRows(before, 50, new Map([[0, first]]));
  expect(ids(rows)).not.toContain("lead-3");
  expect(ids(rows).filter((id) => id === "lead-70")).toEqual(["lead-70"]);
  expect(ids(rows)[0]).toBe("lead-70");
  expect(rows).toHaveLength(99);
});
