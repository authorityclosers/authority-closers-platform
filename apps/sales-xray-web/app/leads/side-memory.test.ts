// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import { OPENING_COOKIE, openingFrom, withOpening } from "./opening-cookie";
import { openingSide, rememberSide, usualSide } from "./side-memory";
import { rememberView } from "./work-views";

const ME = "made-up-person:made-up-homes";
const sides = (inbound: number, cold: number) => ({
  inbound: { leads: inbound, new: 0, to_call: 0, follow_ups: 0 },
  cold: { imported: cold, unworked: 0, attempted: 0 },
});

beforeEach(() => {
  window.localStorage.clear();
  document.cookie = `${OPENING_COOKIE}=; Max-Age=0; Path=/`;
});

it.each([
  // Leads on one side only.
  [12, 0, "team", "inbound"],
  [0, 12, "team", "cold"],
  // Both: Inbound, unless the company lives from Cold.
  [12, 90, "team", "inbound"],
  [300, 2900, "team", "inbound"],
  [1, 7500, "team", "cold"],
  [24, 7500, "team", "cold"],
  // A seller's own fresh leads are never behind the Cold ones.
  [1, 400, "mine", "inbound"],
  [0, 400, "mine", "cold"],
  // Nothing to decide by.
  [0, 0, "team", null],
] as const)(
  "%i Inbound, %i Cold (%s) opens %s",
  (inbound, cold, scope, side) => {
    expect(openingSide(sides(inbound, cold), scope)).toBe(side);
  },
);

it("keeps one side per person and company, and reads an older last view's", () => {
  expect(usualSide(ME)).toBeNull();
  rememberView(ME, { side: "cold", view: "interested" });
  expect(usualSide(ME)).toBe("cold");
  rememberSide(ME, "all");
  expect(usualSide(ME)).toBe("all");
  expect(usualSide("made-up-person:made-up-clinic")).toBeNull();
});

it("tells the server the side and view, never a list with more to it", () => {
  rememberView(ME, { view: "interested" });
  rememberSide(ME, "cold");
  expect(openingFrom(document.cookie, ME)).toEqual({
    side: "cold",
    view: "interested",
  });
  // No id or name in it.
  expect(document.cookie).not.toMatch(/made-up/);
  rememberView(ME, { view: "interested", source: "meta" });
  rememberSide(ME, "cold");
  expect(openingFrom(document.cookie, ME)).toBeNull();
});

it("keeps several companies' openings, the last ones used", () => {
  let cookies = "";
  for (let n = 0; n < 12; n++)
    cookies = `${OPENING_COOKIE}=${withOpening(cookies, `me:${n}`, {
      side: "cold",
      view: "to_call",
    })}`;
  expect(openingFrom(cookies, "me:11")).not.toBeNull();
  expect(openingFrom(cookies, "me:0")).toBeNull();
  expect(cookies.length).toBeLessThan(140);
  // Anything else in it is left alone.
  expect(openingFrom(`${OPENING_COOKIE}=<b>.zz_qq`, "me:1")).toBeNull();
});
