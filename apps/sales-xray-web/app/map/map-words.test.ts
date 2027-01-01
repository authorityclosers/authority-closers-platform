import { describe, expect, it } from "vitest";

import { example as market } from "../market/market-example";
import { example } from "./map-example";
import {
  byState,
  crowd,
  inLens,
  kindOf,
  many,
  ofLens,
  shownOf,
  spotWords,
  tagsOf,
} from "./map-words";

const pune = example.places.find((one) => one.name === "Pune")!;

describe("what the map shows", () => {
  it("counts as people here say it", () => {
    expect(crowd(199_812_341)).toBe("20 crore");
    expect(crowd(1_210_568_112)).toBe("121 crore");
    expect(crowd(380_581)).toBe("3.8 lakh");
    expect(crowd(64_473)).toBe("64,473");
    expect(many(1, "lead")).toBe("1 lead");
    expect(many(1859, "lead")).toBe("1,859 leads");
  });

  it("adds up a state from its places, the fullest first", () => {
    const rows = byState(example.places, "leads");
    expect(rows[0].name).toBe("Maharashtra");
    for (const row of rows)
      expect(row.n).toBe(row.places.reduce((sum, one) => sum + one.leads, 0));
    expect(rows.every((row, n) => !n || rows[n - 1].n >= row.n)).toBe(true);
    // Abroad belongs to no state and is left to the places.
    expect(rows.some((row) => !row.name)).toBe(false);
  });

  it("puts nobody on the map who has no place", () => {
    const shown = shownOf(example, null, "leads");
    const drawn = shown.points.reduce((sum, one) => sum + one.n, 0);
    expect(drawn).toBe(example.places.reduce((sum, one) => sum + one.leads, 0));
    expect(shown.points.every((one) => one.n > 0)).toBe(true);
    expect(shown.tags).toEqual([]);
  });

  it("keeps ads to those an ad brought, and says nothing where it is not told", () => {
    expect(ofLens(pune, "ads")).toBe((pune.meta ?? 0) + (pune.google ?? 0));
    expect(ofLens({ ...pune, meta: null, google: null }, "ads")).toBe(0);
    expect(inLens([{ ...pune, meta: null, google: null }], "ads")).toHaveLength(
      0,
    );
  });

  it("opens the list that the lens is about", () => {
    expect(kindOf("customers", pune)).toBe("customers");
    expect(kindOf("market", pune)).toBe("leads");
    expect(kindOf("market", { ...pune, leads: 0 })).toBe("customers");
  });

  it("stands a rival only where its place is known, and says how exactly", () => {
    if (!market.enabled) throw new Error("the example is on");
    const placed = market.rivals.filter((one) => one.spot);
    expect(tagsOf(market).map((one) => one.id)).toEqual(
      placed.map((one) => one.id),
    );
    const lost = { ...placed[0], spot: undefined };
    expect(spotWords(lost)).toBe("Not on the map: its place isn’t known");
    expect(tagsOf({ ...market, rivals: [lost] })).toEqual([]);
    // A height is a price, so a rival without one has none.
    for (const tag of tagsOf(market)) {
      const one = market.rivals.find(({ id }) => id === tag.id)!;
      if (!one.price) expect(tag.tall).toBeNull();
    }
  });
});
