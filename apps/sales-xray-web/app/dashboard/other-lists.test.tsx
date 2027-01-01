import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { ListCount } from "../leads/lists/lists";
import { OtherLists } from "./other-lists";

const sales: ListCount = {
  key: null,
  name: "Sales",
  purpose: "sales",
  word: "lead",
  leads: 40,
};
const other = (key: string, name: string, extra: Partial<ListCount>) => ({
  ...sales,
  key,
  name,
  purpose: "partners" as const,
  ...extra,
});
const draw = (lists?: ListCount[]) =>
  renderToStaticMarkup(<OtherLists lists={lists} />);

it("draws nothing for a company with only sales, or when nobody waits", () => {
  expect(draw()).toBe("");
  expect(draw([sales])).toBe("");
  expect(draw([sales, other("a", "Partners", {})])).toBe("");
});

it("says one quiet line per list, three at most, each to its own list", () => {
  const html = draw([
    sales,
    other("a b", "Partners", { waiting: 6, late: 3 }),
    other("c", "Suppliers", { late: 2 }),
    other("d", "Experts", {}),
    other("e", "Agencies", { waiting: 1 }),
    other("f", "Press", { waiting: 1 }),
  ]);
  const text = html.replace(/<[^>]+>/g, "");
  expect(text).toContain("Partners: 6 waiting for your reply.");
  expect(text).toContain("Suppliers: 2 late.");
  expect(text).not.toMatch(/Experts|Press|₹|lost/);
  expect(html).toContain('href="/leads?pipeline=a%20b"');
});
