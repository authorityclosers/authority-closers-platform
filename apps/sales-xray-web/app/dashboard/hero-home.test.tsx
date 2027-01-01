// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { LeadRow } from "../leads/leads-client";
import { HeroHome, HeroStart } from "./hero-home";
import type { HomeNow } from "./hero-now";
import { AS_IT_WAS, keepArrangement, keptFirst } from "./hero-order";
import type { HeroData } from "./hero-types";

const read = vi.hoisted(() => ({
  data: null as unknown,
  settled: true,
  answered: false,
  effort: null as unknown,
  jobs: [] as unknown[],
}));
vi.mock("./hero-data", () => ({
  useHeroData: () => ({
    ...read,
    jobsKnown: true,
    revenue: null,
    counts: null,
    targets: null,
  }),
}));
vi.mock("../telemetry", () => ({
  track: vi.fn(),
  screenOf: () => "home",
  telemetry: { active: () => true },
}));
vi.mock("../telemetry-controls", () => ({ trackControlGesture: vi.fn() }));

const NOW = Date.parse("2026-12-14T10:00:00+05:30");
const lead = (name: string, stage: string) =>
  ({
    lead_id: name,
    name,
    stage,
    phone_last4: "1234",
    source_label: "Website",
    created_at: "2026-12-14T09:40:00+05:30",
  }) as LeadRow;
const company = (more: Partial<HomeNow> = {}): HomeNow => ({
  since: "2026-12-01",
  trade: null,
  sellers: 1,
  leads: 1,
  open: 1,
  waiting: 1,
  called: false,
  warm: 0,
  sold: 0,
  sales: [],
  week: [],
  ...more,
});
const data = (more: Partial<HeroData> = {}): HeroData => ({
  now: NOW,
  side: "all",
  month: null,
  money: null,
  moneyKnown: false,
  near: [lead("Asha Rao", "new")],
  waiting: 1,
  late: null,
  calls: null,
  company: company(),
  ...more,
});

let root: Root;
let box: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  read.settled = true;
  read.answered = false;
  read.effort = null;
  read.jobs = [];
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const draw = async (next: HeroData) => {
  read.data = next;
  await act(async () =>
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
const deck = () => box.querySelector<HTMLElement>("[data-hero-deck]");
const front = () => deck()?.dataset.front;

it("waits for every answer, then opens on what the company has", async () => {
  read.settled = false;
  await draw(data());
  expect(deck()).toBeNull();
  read.settled = true;
  await draw(data());
  expect(front()).toBe("fresh");
  expect(box.textContent).toContain("Your first lead");
  expect(keptFirst(null)).toMatchObject({ first: "fresh", point: "uncalled" });
});

it("does not change the picture under the eyes", async () => {
  await draw(data());
  // A minute later the first one has been called and is interested.
  await draw(
    data({
      near: [lead("Asha Rao", "new"), lead("Ravi Shah", "interested")],
      company: company({ leads: 2, called: true, warm: 1 }),
    }),
  );
  expect(front()).toBe("fresh");
});

it("goes on to what is left when a picture has nothing to show any more", async () => {
  await draw(data({ company: company({ since: null }) }));
  expect(front()).toBe("fresh");
  await draw(
    data({
      near: [lead("Asha Rao", "interested")],
      waiting: 0,
      company: company({ since: null, called: true, warm: 1 }),
    }),
  );
  expect(front()).toBe("closest");
});

it("is chosen anew where the app is opened again in another half of a day", async () => {
  const going = {
    near: [lead("Asha Rao", "interested")],
    waiting: 0,
    late: {
      count: 20,
      worth: null,
      leads: [],
      sellers: [],
      href: "/leads",
    },
    company: company({ leads: 90, called: true, warm: 9, sold: 9 }),
  };
  await draw(data(going));
  expect(front()).toBe("late");
  // Noon passes while Home is looked at: nothing moves.
  const noon = Date.parse("2026-12-14T12:20:00+05:30");
  vi.setSystemTime(noon);
  await draw(data({ ...going, now: noon }));
  expect(front()).toBe("late");
  // Out of sight and back, with new figures: the afternoon's picture.
  const back = noon + 60_000;
  vi.setSystemTime(back);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(front()).toBe("late");
  await draw(data({ ...going, now: back + 900 }));
  expect(front()).toBe("closest");
});

it("opens on what was kept, and once more when the company passed a point since", async () => {
  await draw(data());
  expect(front()).toBe("fresh");
  // This visit's own answers: a first sale was made meanwhile.
  const sale = {
    lead_id: "one",
    name: "Kavita Shah",
    day: "2026-12-14",
    amount: 18_000,
  };
  const month = {
    month: "2026-12",
    days: 31,
    today: 14,
    left: 18,
    target: null,
    sets: true,
    won: 18_000,
    sales: 1,
    daily: null,
    unset: 0,
    salesToGo: null,
  };
  const sold = {
    month,
    near: [lead("Asha Rao", "new")],
    company: company({ leads: 2, called: true, sold: 1, sales: [sale] }),
  };
  read.answered = true;
  await draw(data({ ...sold, now: NOW + 700 }));
  expect(front()).toBe("month");
  expect(keptFirst(null)).toMatchObject({
    first: "month",
    point: "first-sales",
  });
  // Only that once: later answers change the figures, not the page.
  await draw(
    data({
      ...sold,
      now: NOW + 3_000,
      month: { ...month, won: 90_000, sales: 5 },
    }),
  );
  expect(front()).toBe("month");
});

it("waits for all of a new day's answers before it chooses", async () => {
  await draw(data());
  expect(front()).toBe("fresh");
  // Midnight: yesterday's figures are gone, and one new answer is in first.
  read.settled = false;
  const none = { near: [], waiting: 0, company: null };
  await draw(data(none));
  expect(deck()).toBeNull();
  await draw(data({ ...none, near: [lead("Ravi Shah", "interested")] }));
  expect(deck()).toBeNull();
  read.settled = true;
  await draw(data({ near: [lead("Asha Rao", "new")] }));
  expect(front()).toBe("fresh");
});

it("lets what a person chose win over the rule", async () => {
  keepArrangement(null, { ...AS_IT_WAS, pin: "path" });
  await draw(data());
  expect(front()).toBe("path");
  await act(async () =>
    keepArrangement(null, { ...AS_IT_WAS, hidden: ["fresh"] }),
  );
  await draw(data());
  expect(front()).toBe("path");
  expect(box.textContent).not.toContain("Your first lead");
  await act(async () =>
    keepArrangement(null, {
      ...AS_IT_WAS,
      mode: "mine",
      pictures: ["fresh", "path", "month", "closest", "late", "week"],
    }),
  );
  await draw(data());
  expect(front()).toBe("fresh");
});

const button = (word: string) =>
  [...box.querySelectorAll("button")].find((one) => one.textContent === word);
const example = () => box.querySelector('a[href="/analysis/sample"]');

it("lets the first steps be skipped, keeps that, and brings them back", async () => {
  const start = () =>
    act(async () => root.render(<HeroStart>below</HeroStart>));
  await start();
  expect(example()?.textContent).toBe("See an example report");
  await act(async () => button("Skip for now")?.click());
  expect(deck()).toBeNull();
  expect(box.textContent).toContain("below");
  // Home opened again: still away, with the way back.
  await act(async () => root.unmount());
  root = createRoot(box);
  await start();
  expect(deck()).toBeNull();
  expect(example()).not.toBeNull();
  await act(async () => button("Show first steps")?.click());
  expect(front()).toBe("path");
});

it("asks for a missing number on Home and offers the example until the first call", async () => {
  const bare = { ...lead("Asha Rao", "new"), phone_last4: null } as LeadRow;
  await draw(data({ near: [bare] }));
  expect(front()).toBe("fresh");
  expect(box.textContent).toContain("Needs a phone number");
  expect(button("Add phone number")).toBeTruthy();
  expect(button("Call Asha")).toBeUndefined();
  expect(example()).not.toBeNull();
  await act(async () => button("Skip for now")?.click());
  await draw(data({ near: [bare] }));
  expect(box.querySelector('[aria-label="First steps"]')).toBeNull();
  expect(button("Show first steps")).toBeTruthy();
  await draw(data({ company: company({ called: true }) }));
  expect(example()).toBeNull();
});

it("gives a company with nothing in it one step to take", async () => {
  await act(async () => root.render(<HeroStart>below</HeroStart>));
  expect(front()).toBe("path");
  expect(box.textContent).toContain("Your first lead");
  expect(box.textContent).toContain("below");
  expect(
    [...box.querySelectorAll("button")].map((button) => button.textContent),
  ).toEqual(["Add a lead", "Import a sheet", "Skip for now"]);
});

it("calls the day of one person alone no team", async () => {
  const side = (attempted: number) => ({ attempted, connected: 0 });
  const seller = (person_id: string) => ({
    person_id,
    name: person_id,
    photo_url: null,
    inbound: side(4),
    cold: side(0),
  });
  const day = (...sellers: object[]) => ({
    sellers,
    inbound: side(4),
    cold: side(0),
  });
  read.effort = day(seller("Asha"));
  await draw(data());
  expect(box.querySelector("[aria-expanded] h2")?.textContent).toBe("Today");
  expect(box.querySelector("table")).toBeNull();
  read.effort = day(seller("Asha"), seller("Ravi"));
  await draw(data());
  expect(box.querySelector("[aria-expanded] h2")?.textContent).toBe(
    "Team today",
  );
  expect(box.querySelectorAll("tbody tr")).toHaveLength(2);
});

it("says the late ones once where the picture is about them and nothing else waits", async () => {
  read.jobs = [{ key: "late", label: "Late", count: 20, href: "/leads" }];
  const going = data({
    waiting: 0,
    near: [lead("Asha Rao", "interested")],
    late: {
      count: 20,
      worth: null,
      leads: [],
      sellers: [],
      href: "/leads",
    },
    company: company({ leads: 90, called: true, warm: 9, sold: 9 }),
  });
  await draw(going);
  expect(front()).toBe("late");
  const plate = () =>
    box.querySelector('[data-plate="todo"]:not([hidden])')?.textContent;
  expect(plate()).toBeUndefined();
  read.jobs = [
    ...read.jobs,
    { key: "fresh", label: "New", count: 3, href: "/leads" },
  ];
  await draw({ ...going });
  expect(plate()).toBe("3new leads");
});
