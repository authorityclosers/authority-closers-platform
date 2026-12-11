import { expect, test } from "vitest";
import { fitPalette, type PaletteEntry } from "./desktop-palette";
import { findWithTypos } from "./find-ranking";

test("fits complete groups into the laptop viewport without scrolling", () => {
  const groups = ["Go to", "Leads", "Calls", "People"].map((group) =>
    Array.from(
      { length: 12 },
      (_, index): PaletteEntry => ({
        id: `${group}:${index}`,
        group,
        label: String(index),
        icon: null,
        run: () => undefined,
      }),
    ),
  );
  const visible = fitPalette(groups, 614);
  const headings = new Set(visible.map((entry) => entry.group));
  expect(headings.size).toBe(4);
  expect(visible.length * 34 + headings.size * 24).toBeLessThanOrEqual(
    614 - 614 * 0.12 - 167,
  );
  expect(fitPalette(groups, 900)).toHaveLength(15);
});

test("keeps exact aliases ahead of the single-edit fallback", () => {
  const billing = {
    label: "Plan & billing",
    href: "/plans",
    group: "Settings",
    words: ["बिलिंग", "recharge"],
  };
  const tasks = {
    label: "Tasks",
    href: "/tasks",
    group: "Work",
    words: ["काम"],
  };
  expect(findWithTypos([tasks, billing], "बिलिंग")).toEqual([billing]);
  expect(findWithTypos([tasks, billing], "bililng")).toEqual([billing]);
  expect(findWithTypos([tasks, billing], "taks")).toEqual([tasks]);
  expect(findWithTypos([tasks, billing], "unrelated")).toEqual([]);
});
