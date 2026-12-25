// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { LeadRow } from "../leads/leads-client";
import { holdersOf, latePicture } from "./hero-late";
import { DEPTH, numberGlyphs, numberLook } from "./hero-late-number";
import type { HeroAct, HeroData, HeroLate } from "./hero-types";

const lead = (more: Partial<LeadRow> = {}) =>
  ({
    lead_id: "a",
    revision: 2,
    name: "Asha Rao",
    phone_last4: "1234",
    ...more,
  }) as LeadRow;
const late = (more: Partial<HeroLate> = {}): HeroLate => ({
  count: 26,
  worth: 210_000,
  leads: [lead(), lead({ lead_id: "b" })],
  sellers: [
    { id: "p1", name: "Rohit Pawar", count: 14 },
    { id: "p2", name: "Neha Kulkarni", count: 7 },
    { id: "p3", name: "Imran Shaikh", count: 5 },
  ],
  href: "/leads?tab=all&due=late&side=all",
  ...more,
});
const data = (mine: HeroLate | null) => ({ late: mine }) as HeroData;

let host: HTMLDivElement;
let root: Root;
let acts: HeroAct[];
const draw = (mine: HeroLate) =>
  act(async () =>
    root.render(
      <latePicture.Picture
        data={data(mine)}
        active
        onAct={(next) => acts.push(next)}
        stage={null}
        live={false}
        tell={() => {}}
      />,
    ),
  );
const words = () => host.textContent!.replace(/\s+/g, " ");
const press = (text: string) =>
  act(async () =>
    Array.from(host.querySelectorAll("button"))
      .find((one) => one.textContent!.includes(text))!
      .click(),
  );

beforeEach(() => {
  acts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("is in the deck only while a follow-up is late", () => {
  expect(latePicture.has(data(null))).toBe(false);
  expect(latePicture.has(data(late({ count: 0 })))).toBe(false);
  expect(latePicture.has(data(late()))).toBe(true);
});

it("says how many, what waits with them and who holds how many", async () => {
  await draw(late());
  expect(words()).toContain("26 late follow-ups");
  expect(words()).toContain("About ₹2.1 L waits with them");
  expect(
    Array.from(host.querySelectorAll("li"), (row) =>
      row
        .querySelector("b")!
        .textContent!.concat(" ", row.querySelector("span")!.textContent!),
    ),
  ).toEqual(["14 Rohit", "7 Neha", "5 Imran"]);
});

it("calls the first one, and the number opens the list", async () => {
  await draw(late());
  await press("Call the first one");
  await press("late follow-ups");
  expect(acts).toEqual([
    { kind: "call", lead: lead() },
    { kind: "go", href: "/leads?tab=all&due=late&side=all" },
  ]);
});

it("guesses no money, and opens the list where there is nobody to call", async () => {
  await draw(late({ worth: null, leads: [lead({ phone_last4: null })] }));
  expect(words()).not.toContain("₹");
  await press("See who");
  expect(acts).toEqual([
    { kind: "go", href: "/leads?tab=all&due=late&side=all" },
  ]);
});

it("one is one", async () => {
  await draw(
    late({ count: 1, sellers: [{ id: "p1", name: "Rohit Pawar", count: 1 }] }),
  );
  expect(words()).toContain("1 late follow-up");
  expect(words()).toContain("waits with it");
  expect(words()).toContain("Call now");
  // One person holds it: that says nothing.
  expect(host.querySelector("ul")).toBeNull();
});

it("three by name and the rest as one, adding up to the number", () => {
  const five = [9, 7, 5, 3, 1].map((count, n) => ({
    id: `p${n}`,
    name: `N${n}`,
    count,
  }));
  // One more is with someone whose name isn't known.
  const { shown, more } = holdersOf(late({ count: 26, sellers: five }));
  expect(shown.map(({ count }) => count)).toEqual([9, 7, 5]);
  expect(more).toBe(5);
  expect(holdersOf(late()).more).toBe(0);
});

it("writes the number as India does, and it fits whatever its length", () => {
  expect(numberGlyphs(1284).glyphs).toHaveLength(5);
  expect(numberGlyphs(123456).glyphs).toHaveLength(8);
  for (const count of [1, 7, 26, 111, 888, 1284, 28888, 123456])
    for (const [w, h, wide] of [
      [360, 230, false],
      [390, 262, false],
      [760, 540, true],
      [500, 460, true],
    ] as const) {
      const { width } = numberGlyphs(count);
      const { size, far, ry } = numberLook(w, h, width, wide);
      // The side that comes nearest is the largest.
      const half = (width / 2) * size;
      const near =
        far / (far - half * Math.sin(Math.abs(ry)) - (DEPTH / 2) * size);
      const across =
        (half * Math.cos(ry) + (DEPTH / 2) * size * Math.sin(Math.abs(ry))) *
        near;
      expect(across).toBeLessThan(w / 2);
      expect(400 * size * near).toBeLessThan(h / 2);
    }
});
