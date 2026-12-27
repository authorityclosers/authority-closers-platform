// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { HeroHome } from "./hero-home";
import type { HeroData } from "./hero-types";

const read = vi.hoisted(() => ({ data: null as unknown, settled: true }));
vi.mock("./hero-data", () => ({
  useHeroData: () => ({
    ...read,
    answered: read.settled,
    jobs: [],
    jobsKnown: true,
    effort: null,
    revenue: null,
    counts: null,
    targets: null,
  }),
}));
vi.mock("./hero-outline", () => ({ HeroOutline: () => <p data-outline="" /> }));
vi.mock("../telemetry", () => ({
  track: vi.fn(),
  screenOf: () => "home",
  telemetry: { active: () => false },
}));
vi.mock("../telemetry-controls", () => ({ trackControlGesture: vi.fn() }));

const NOW = Date.parse("2026-12-14T15:00:00+05:30");
const none: HeroData = {
  now: NOW,
  side: "all",
  month: null,
  money: null,
  moneyKnown: false,
  near: [],
  waiting: 0,
  late: null,
  calls: null,
  company: null,
};
const month: HeroData = {
  ...none,
  month: {
    month: "2026-12",
    days: 31,
    today: 14,
    left: 18,
    target: 500_000,
    sets: false,
    won: 250_000,
    sales: 3,
    daily: null,
    unset: 0,
    salesToGo: null,
  },
};

let root: Root;
let box: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const draw = (data: HeroData, settled: boolean) => {
  Object.assign(read, { data, settled });
  return act(async () =>
    root.render(
      <HeroHome
        stages={undefined}
        undecided={false}
        desk={null}
        me={null}
        side="all"
        onSide={() => {}}
        ask={null}
        mine={null}
        floor={() => null}
      />,
    ),
  );
};

it("keeps the picture's place when a new day begins, and draws today's", async () => {
  await draw(month, true);
  expect(box.querySelector("[data-hero-deck]")).not.toBeNull();
  // Past midnight: yesterday's figures are no answer, today's are on the way.
  await draw(none, false);
  expect(box.querySelector("[data-hero-deck]")).toBeNull();
  expect(box.querySelector("[data-outline]")).not.toBeNull();
  await draw(month, false);
  expect(box.querySelector("[data-outline]")).not.toBeNull();
  await draw(month, true);
  expect(box.querySelector("[data-outline]")).toBeNull();
  expect(
    box.querySelector<HTMLElement>("[data-hero-deck]")?.dataset.front,
  ).toBe("month");
});
