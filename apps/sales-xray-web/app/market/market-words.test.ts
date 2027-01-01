import { expect, it } from "vitest";

import { boardOf, labelsOf, project, restOf } from "./board-look";
import type { MarketOn, Rival } from "./market-client";
import { example } from "./market-example";
import {
  against,
  byPrice,
  farWords,
  figure,
  gapWords,
  priceWords,
  rupees,
  shortFigure,
  sourceWords,
} from "./market-words";

const ours = example.asks!.price!;
const one = (id: string) => example.rivals.find((rival) => rival.id === id)!;

it("writes a price in full, never rounded to another one", () => {
  expect(rupees(1450)).toBe("₹1,450");
  expect(rupees(450000)).toBe("₹4.5 lakh");
  expect(rupees(456789)).toBe("₹4,56,789");
  expect(rupees(12500000)).toBe("₹1.25 crore");
  expect(figure({ low: 1450, high: 1900, unit: "sq_ft" })).toBe(
    "₹1,450 to ₹1,900",
  );
  expect(priceWords({ low: 1450, high: 1450, unit: "sq_ft" })).toBe(
    "₹1,450 a sq ft",
  );
  expect(priceWords({ low: 9000, high: 9000, unit: "once" })).toBe("₹9,000");
  expect(shortFigure({ low: 1200000, high: 1500000, unit: "once" })).toBe(
    "₹12–15 lakh",
  );
  expect(shortFigure({ low: 90000, high: 150000, unit: "once" })).toBe(
    "₹90,000–1.5 lakh",
  );
});

it("holds two prices against each other only when both are counted the same way", () => {
  expect(against(one("gokul"), ours)).toBe("less");
  expect(gapWords(one("gokul"), ours)).toBe("₹150 less than you");
  expect(gapWords(one("mohini"), ours)).toBe("₹300 more than you");
  expect(against(one("gokul"), { ...ours, unit: "month" })).toBe("none");
  expect(gapWords(one("gokul"), { ...ours, unit: "month" })).toBe("");
  expect(gapWords(one("rangoli"), ours)).toBe("No price found");
  // A range has no one gap.
  expect(gapWords(one("gokul"), { ...ours, high: 1800 })).toBe("Less than you");
  expect(gapWords(one("gokul"), { ...ours, low: 1400 })).toBe(
    "About your price",
  );
  expect(byPrice(example.rivals, ours).at(-1)!.id).toBe("rangoli");
});

it("says where a fact stands and its day, and which day it is", () => {
  const { source } = one("gokul");
  expect(sourceWords(source)).toBe("gokul.example, 20 Dec");
  expect(sourceWords({ ...source, on: null })).toBe(
    "gokul.example, read 26 Dec",
  );
  expect(sourceWords({ by: "you", seen: "2026-12-25" })).toBe(
    "You told us, 25 Dec",
  );
});

const market = (rivals: Rival[]): MarketOn => ({ ...example, rivals });

it("stands everybody on the board as tall as the price and apart from the rest", () => {
  const { stands, rings } = boardOf(example);
  const of = (id: string) => stands.find((stand) => stand.id === id)!;
  expect(rings.map(({ km }) => km)).toEqual([5, 10]);
  // From nothing: twice the price is twice as tall.
  expect(of("swara").tall / of("madhav").tall).toBeCloseTo(2250 / 1250, 5);
  expect(of("rangoli").tall).toBeLessThan(of("madhav").tall / 2);
  expect(of("rangoli").kind).toBe("none");
  for (const a of stands)
    for (const b of stands)
      if (a.id < b.id)
        expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(1.7);
});

it("stands one without a distance outside every ring, and says so", () => {
  const away = { ...one("mohini"), at: null };
  const board = boardOf(
    market(
      example.rivals.map((rival) => (rival.id === away.id ? away : rival)),
    ),
  );
  const out = (id: string) => {
    const { x, z } = board.stands.find((stand) => stand.id === id)!;
    return Math.hypot(x, z);
  };
  const rim = Math.max(...board.rings.map(({ radius }) => radius));
  expect(out("mohini")).toBeGreaterThan(rim + 1);
  expect(out("swara")).toBeLessThanOrEqual(rim + 0.01);
  expect(farWords(away, true)).toBe("Aundh, distance not known");
  expect(farWords({ ...away, area: "" }, true)).toBe("Distance not known");
  expect(farWords(away)).toBe("Aundh");
});

it("never holds two ways to count beside each other, your price or not", () => {
  const whole = {
    ...one("swara"),
    price: {
      ...one("swara").price!,
      low: 450000,
      high: 450000,
      unit: "once" as const,
    },
  };
  const rivals = example.rivals.map((rival) =>
    rival.id === "swara" ? whole : rival,
  );
  const board = boardOf({
    ...example,
    asks: { ...example.asks!, price: null },
    rivals,
  });
  const tall = (id: string) =>
    board.stands.find((stand) => stand.id === id)!.tall;
  expect(tall("swara")).toBe(tall("rangoli"));
  expect(tall("mohini") / tall("madhav")).toBeCloseTo(1900 / 1250, 5);
  expect(byPrice(rivals, null)[0].id).toBe("madhav");
});

it("has no rings and no distance where nobody's place is known", () => {
  const board = boardOf(
    market(example.rivals.map((rival) => ({ ...rival, at: null }))),
  );
  expect(board.rings).toEqual([]);
  expect(board.stands).toHaveLength(7);
});

it("stays in its box with twelve on it, at any turn", () => {
  const many = Array.from({ length: 12 }, (_, n) => ({
    ...example.rivals[n % 6],
    id: `r${n}`,
    at: { km: 1 + n * 4, turn: n * 47 },
  }));
  const board = boardOf(market(many));
  for (const turn of [restOf(board), 1, 2.5, -2])
    for (const stand of board.stands) {
      const foot = project([stand.x, 0, stand.z], turn, 360, 288);
      const label = labelsOf(board.stands, turn, 360, 288).get(stand.id);
      expect(foot.x).toBeGreaterThan(0);
      expect(foot.x).toBeLessThan(360);
      expect(foot.y).toBeLessThan(288);
      if (label) expect(label.y).toBeGreaterThan(0);
    }
  // Long prices never lie on each other; the one in front and you keep theirs.
  const wide = () => 96;
  for (const turn of [restOf(board), 1, 2.5, -2]) {
    const labels = labelsOf(board.stands, turn, 360, 288, {
      chosen: "r3",
      wide,
    });
    expect(labels.has("you") && labels.has("r3")).toBe(true);
    const all = [...labels.values()];
    for (const one of all)
      for (const two of all)
        if (one !== two)
          expect(
            Math.abs(one.x - two.x) >= 96 || Math.abs(one.y - two.y) >= 19,
          ).toBe(true);
  }
});
