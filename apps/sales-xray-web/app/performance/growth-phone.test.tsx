import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The New layout on a computer; off by default.
const desktopUi = vi.hoisted(() => ({ calm: false }));
vi.mock("../shell/calm/desktop-ui", async (original) => ({
  ...(await original<typeof import("../shell/calm/desktop-ui")>()),
  useDesktopUi: () => desktopUi.calm,
}));

import { dayName, indiaToday, shiftDay } from "../dashboard/home-day";
import { SideGlass, speedTurn } from "./growth-phone";
import type { Effort, SellerEffort, SideEffort } from "./performance-client";
import { PerformanceView } from "./performance-view";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const side = (extra: Partial<SideEffort> = {}): SideEffort => ({
  attempted: 0,
  connected: 0,
  talk_seconds: 0,
  leads_attempted: 0,
  reached: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  worked_interested: 0,
  backlog: 0,
  eligible: 0,
  first_call_minutes: null,
  late: 0,
  missed_calls: 0,
  not_called_back: 0,
  ...extra,
});

// Fictional sellers and numbers.
const seller = (
  id: number,
  name: string,
  inbound: SideEffort,
  cold: SideEffort,
): SellerEffort => ({
  person_id: `00000000-0000-4000-8000-00000000000${id}`,
  name,
  inbound,
  cold,
  breaks: [],
  unplanned_break_minutes: 0,
  first_call_at: null,
  last_call_at: "2026-10-30T12:10:00Z",
  tasks_late: 0,
  missing_recordings: 0,
});

const inbound = side({
  attempted: 40,
  connected: 16,
  talk_seconds: 4800,
  leads_attempted: 30,
  reached: 14,
  interested: 5,
  meetings: 2,
  worked_interested: 6,
  backlog: 3,
  eligible: 40,
  first_call_minutes: 7,
  late: 2,
  missed_calls: 3,
  not_called_back: 1,
});
const cold = side({
  attempted: 60,
  connected: 12,
  talk_seconds: 1800,
  leads_attempted: 55,
  reached: 11,
  interested: 2,
  worked_interested: 2,
  backlog: 900,
  eligible: 1000,
  late: 1,
});
const team: Effort = {
  days: 1,
  start: "2026-10-29T18:30:00Z",
  end: "2026-10-30T12:00:00Z",
  team: true,
  sellers: [
    seller(1, "Asha Fictional", inbound, side()),
    seller(2, "Ravi Sample", side(), cold),
    seller(3, "Meera Example", side(), side()),
  ],
  inbound,
  cold,
  missing_recordings: 2,
};

let root: Root;
let host: HTMLDivElement;
let asked: string[];
let held: Promise<void> | null;

const width = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query.includes("max-width")
      ? px <= Number(/max-width: ([\d.]+)px/.exec(query)![1])
      : query.includes("min-width")
        ? px >= Number(/min-width: ([\d.]+)px/.exec(query)![1])
        : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

beforeEach(() => {
  asked = [];
  held = null;
  window.history.replaceState(null, "", "/growth");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      asked.push(url);
      if (url.includes("/performance/sellers")) {
        if (held) await held;
        return Response.json({
          ...team,
          days: Number(/days=(\d+)/.exec(url)?.[1] ?? team.days),
        });
      }
      if (url.includes("/activity/summary"))
        return Response.json({
          start: shiftDay(indiaToday(), -29),
          today: indiaToday(),
          people: [
            {
              daily: [
                { day: shiftDay(indiaToday(), -1), calls: 12 },
                { day: indiaToday(), calls: 1 },
              ],
            },
          ],
        });
      return new Response("{}", { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  desktopUi.calm = false;
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => new Promise<void>((done) => setTimeout(done, 20)));
async function mount() {
  await act(async () => root.render(<PerformanceView visual />));
  await settle();
}
const named = (name: string) =>
  host.querySelector<HTMLElement>(`[aria-label="${name}"]`);
const words = (node: Element | null) =>
  node?.textContent?.replace(/\s+/g, " ").trim();
const reads = () => asked.filter((url) => url.includes("/sellers?"));

it("gives a computer the same pictures side by side, under its own period switch", async () => {
  width(1280);
  await mount();
  const days = '[aria-label="Growth for"] [data-day]';
  expect(named("Growth for")).not.toBeNull();
  // The seven days are a phone's: a computer neither shows nor reads them.
  expect(host.querySelector(days)).toBeNull();
  expect(asked.some((url) => url.includes("activity/summary?days=30"))).toBe(
    false,
  );
  expect(words(named("Speed to new lead"))).toContain("7 min");
  expect(
    [...named("From calls to meetings")!.querySelectorAll("strong")].map(
      (step) => words(step.parentElement),
    ),
  ).toEqual([
    "100calls",
    "28connected28%",
    "25leads reached",
    "7interested28%",
    "2meetings29%",
  ]);
  // Every seller who called is a row, most calls first; the rest are one line.
  const rows = named("Each seller's calls")!;
  expect(
    [...rows.querySelectorAll("button")].map((row) =>
      row.getAttribute("data-sx-feature"),
    ),
  ).toEqual(Array(2).fill("performance_growth_visual_seller"));
  expect(words(rows)).toMatch(/^Ravi Sample.*Asha Fictional/);
  expect(host.textContent).toContain("1 more seller with no calls yet.");
  // Today each row says how many of its calls have a recording, so the
  // manager's own recordings need no card under the team's.
  expect(words(rows)).toMatch(/connected · (\d+|none) recorded/);
  await act(async () =>
    root.render(<PerformanceView visual foot={<p>Your recordings</p>} />),
  );
  expect(host.textContent).not.toContain("Your recordings");
});

it("tells a phone each number once, from calls down to meetings", async () => {
  width(390);
  await mount();
  expect(
    host.querySelector('[aria-label="Growth for"] [data-day]'),
  ).not.toBeNull();
  expect(words(named("Speed to new lead"))).toContain("7 min");
  const steps = [
    ...named("From calls to meetings")!.querySelectorAll("strong"),
  ].map((step) => step.parentElement!);
  expect(steps.map((step) => words(step))).toEqual([
    "100calls",
    "28connected28%",
    "25leads reached",
    "7interested28%",
    "2meetings29%",
  ]);
  expect(steps[0]!.getAttribute("href")).toBe(
    "/analysis/calls?day=today&team=1",
  );
  // Leads, not calls: no list of calls is as long.
  expect(steps[2]!.getAttribute("href")).toBeNull();
  const needs = named("Needs attention")!;
  // High on the page, before what was done: the round + in the bottom corner
  // never stands on its last number.
  expect(
    needs.compareDocumentPosition(named("From calls to meetings")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    [...needs.querySelectorAll("a")].map((need) =>
      need.getAttribute("data-need"),
    ),
  ).toEqual(expect.arrayContaining(["late", "backlog", "recordings"]));
  expect(words(needs.querySelector('[data-need="recordings"]'))).toMatch(
    /No recording$/,
  );
  // Two sellers talked: each one's share. One without calls has no card.
  const talk = named("Talk time by seller")!;
  expect([...talk.querySelectorAll("b")].map((b) => b.textContent)).toEqual([
    "73%",
    "27%",
  ]);
  expect(host.textContent).not.toContain("Meera");
});

it("opens a past day from its tube, and steps the old numbers back meanwhile", async () => {
  width(390);
  await mount();
  const yesterday = shiftDay(indiaToday(), -1);
  const tube = host.querySelector<HTMLButtonElement>(
    `[data-day="${yesterday}"]`,
  )!;
  expect(tube.getAttribute("aria-label")).toMatch(/, 12 calls$/);
  let go = () => {};
  held = new Promise<void>((done) => (go = done));
  await act(async () => tube.click());
  // The numbers stay, marked busy, until the day's own arrive.
  expect(host.querySelector('[aria-busy="true"]')?.textContent).toContain(
    "calls",
  );
  expect(reads().at(-1)).toContain(yesterday);
  go();
  await settle();
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expect(tube.getAttribute("aria-pressed")).toBe("true");
  // How leads stand now is not how they stood then.
  expect(host.querySelector('[data-need="late"]')).toBeNull();
  expect(host.querySelector('[data-need="backlog"]')).toBeNull();
  expect(
    named("From calls to meetings")!.querySelector("a")!.getAttribute("href"),
  ).toBe("/analysis/calls?day=yesterday&team=1");

  // 7 days, and a second tap goes back to the day.
  const week = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "7 days",
  )!;
  await act(async () => week.click());
  await settle();
  expect(reads().at(-1)).toContain("days=7");
  expect(reads().at(-1)).not.toContain(yesterday);
  await act(async () => week.click());
  await settle();
  expect(reads().at(-1)).toContain("days=1");
  expect(reads().at(-1)).toContain(yesterday);
});

it("opens the period its address asks for, and keeps the one chosen there", async () => {
  const at = async (mode: "visible" | "hidden") => {
    await act(async () =>
      root.render(
        <Activity mode={mode}>
          <PerformanceView visual />
        </Activity>,
      ),
    );
    await settle();
  };
  const tap = async (name: string) => {
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === name)!
        .click(),
    );
    await settle();
  };
  width(390);
  // A link to the week, as Results has: the week, not today.
  window.history.replaceState(null, "", "/growth?period=7");
  await at("visible");
  expect(host.querySelector("strong")?.textContent).toBe("Last 7 days");
  // At large text a long name slides to its end, never cut.
  expect(host.querySelector("strong > span > span")?.textContent).toBe(
    "Last 7 days",
  );
  expect(reads()).toEqual(["/v1/lead-desk/performance/sellers?days=7"]);
  // The calls without a recording are today's alone, and the label says so.
  expect(words(host.querySelector('[data-need="recordings"]'))).toMatch(
    /Unrecorded today$/,
  );
  // The choice is in the address, so Back from a list finds it again.
  await tap("Month");
  expect(window.location.search).toBe("?period=month");
  await tap("Month");
  expect(window.location.search).toBe("");
  expect(reads().at(-1)).toContain("days=1");
  // The tab stays open behind the others: a link opens its own period.
  await at("hidden");
  window.history.replaceState(null, "", "/growth?period=7");
  await at("visible");
  expect(host.querySelector("strong")?.textContent).toBe("Last 7 days");
  // A day picked there is that day, over today.
  const yesterday = shiftDay(indiaToday(), -1);
  await act(async () =>
    host.querySelector<HTMLButtonElement>(`[data-day="${yesterday}"]`)!.click(),
  );
  await settle();
  expect(window.location.search).toBe(`?day=${yesterday}`);
  expect(reads().at(-1)).toContain(yesterday);
});

it("lists on a seller's sheet the day the page is on", async () => {
  width(390);
  const open = async (day: string) => {
    window.history.replaceState(null, "", `/growth?day=${day}`);
    await act(async () => root.render(<PerformanceView key={day} visual />));
    await settle();
    const card = () =>
      host.querySelector<HTMLElement>(
        '[aria-label="Each seller\'s calls"] a[aria-haspopup="dialog"]',
      );
    await vi.waitFor(() => expect(card()).not.toBeNull());
    asked = [];
    await act(async () => card()!.click());
    await settle();
    return {
      titles: [
        ...document.querySelectorAll("dialog[open] h2, dialog[open] h3"),
      ].map((title) => title.textContent),
      lists: asked.filter((url) => url.includes("/activity?")),
    };
  };
  const yesterday = shiftDay(indiaToday(), -1);
  const first = await open(yesterday);
  expect(first.lists).toEqual([
    expect.stringContaining("/activity?day=yesterday&person="),
  ]);
  expect(first.titles).toContain("Yesterday");
  expect(first.titles).not.toContain("Today");
  // An older day has its numbers alone: today's calls are not that day's.
  const older = await open(shiftDay(indiaToday(), -9));
  expect(older.lists).toEqual([]);
  expect(older.titles).not.toContain("Today");
});

it("never shows one day's numbers under another day's name", async () => {
  // The tab stays open behind the others; its address is today's again when
  // it is opened from the bar.
  width(390);
  const at = async (mode: "visible" | "hidden") => {
    await act(async () =>
      root.render(
        <Activity mode={mode}>
          <PerformanceView visual />
        </Activity>,
      ),
    );
    await settle();
  };
  const yesterday = shiftDay(indiaToday(), -1);
  window.history.replaceState(null, "", `/growth?day=${yesterday}`);
  await at("visible");
  expect(words(named("From calls to meetings"))).toContain("100calls");
  await at("hidden");
  window.history.replaceState(null, "", "/growth");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response("{}", { status: 503 })),
  );
  await at("visible");
  expect(host.querySelector("strong")?.textContent).toBe("Today");
  expect(named("From calls to meetings")).toBeNull();
  expect(host.textContent).toContain("Growth didn't load");
});

it("opens every number, the export and each seller on a phone's Performance", async () => {
  width(390);
  await act(async () => root.render(<PerformanceView />));
  await settle();
  // Everyone, those without a call last: who has not started is seen too.
  const cards = named("Each seller's calls")!;
  expect(words(cards)).toContain("Meera");
  expect(cards.textContent!.indexOf("Meera")).toBeGreaterThan(
    cards.textContent!.indexOf("Asha"),
  );
  // The same page as Growth, not a table.
  expect(named("From calls to meetings")).not.toBeNull();
  expect(host.querySelector("table")).toBeNull();
  expect(words(host)).toContain("Not called back");
  expect(words(host)).toContain("Still new");
  expect(
    [...host.querySelectorAll("button")].some(
      (button) => words(button) === "Export",
    ),
  ).toBe(true);
  // One tap opens a number's list.
  expect(
    host.querySelector('dd[data-side="cold"] a[href*="stage=new"]')
      ?.textContent,
  ).toBe("900");
});

it("says a seller had no calls on a day that is over, never that none came yet", async () => {
  width(390);
  window.history.replaceState(
    null,
    "",
    `/performance?day=${shiftDay(indiaToday(), -1)}`,
  );
  await act(async () => root.render(<PerformanceView />));
  await settle();
  const cards = words(named("Each seller's calls"));
  expect(cards).toContain("No calls");
  expect(cards).not.toContain("No calls yet");
});

it("turns the dial by the minutes that matter most", () => {
  expect(speedTurn(0)).toBe(0);
  expect(speedTurn(120)).toBe(1);
  expect(speedTurn(900)).toBe(1);
  // The first quarter of an hour takes more than half the dial.
  expect(speedTurn(15)).toBeGreaterThan(0.5);
  expect(speedTurn(-3)).toBe(0);
});

it("parts Inbound and Cold where their calls part, with room for both", async () => {
  await act(async () =>
    root.render(
      <SideGlass
        effort={{
          ...team,
          inbound: side({ attempted: 2 }),
          cold: side({ attempted: 98, connected: 49 }),
        }}
      />,
    ),
  );
  const glass = host.querySelector<HTMLElement>("[style*='--split']")!;
  expect(glass.style.getPropertyValue("--split")).toBe("36%");
  expect(words(host)).toContain("Cold 49 50%");
  // Unknown outcomes show only when the server counts them.
  expect(host.textContent).not.toContain("Unknown outcomes");
});

// 22 Dec 2026: the New layout's lists on a computer leave older leads out.
it("says the length of the list Overdue opens under every number", async () => {
  const lists: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      lists.push(String(input));
      return Response.json({ leads: [], total: 1 });
    }),
  );
  const own: Effort = { ...team, team: false, cold: side() };
  const overdue = () => {
    const link = host.querySelector('dd[data-side="inbound"] a[href*="late"]');
    return [link?.textContent, link?.getAttribute("href")];
  };
  await act(async () => root.render(<SideGlass effort={own} open />));
  await settle();
  // Elsewhere one person's own number is that length already.
  expect(overdue()).toEqual(["2", "/leads?tab=all&due=late"]);
  expect(lists.filter((path) => path.includes("due=late"))).toEqual([]);
  desktopUi.calm = true;
  await act(async () => root.render(<SideGlass effort={{ ...own }} open />));
  await settle();
  expect(overdue()).toEqual(["1", "/leads?tab=all&due=late"]);
  const late = () => lists.filter((path) => path.includes("due=late"));
  expect(late()).toEqual([
    "/v1/lead-desk/leads?scope=mine&side=inbound&due=late&view=to_call&fresh=1&offset=100000",
  ]);
  // A team's adds up its sellers: its list has the leads with no seller too.
  desktopUi.calm = false;
  await act(async () =>
    root.render(<SideGlass effort={{ ...own, team: true }} open />),
  );
  await settle();
  expect(late()).toHaveLength(2);
  expect(late()[1]).toContain("?scope=team&side=inbound&due=late");
  expect(overdue()).toEqual(["1", "/leads?tab=all&due=late"]);
  expect(lists).toContain(
    "/v1/lead-desk/leads?scope=team&side=inbound&view=all&stage=new&offset=100000",
  );
});

/** The team before anyone has called; one chosen day keeps the calls it had. */
function noCallsYet(yesterday: Effort | null) {
  const answer = globalThis.fetch;
  const nobody: Effort = {
    ...team,
    inbound: side({ backlog: 3, late: 2, eligible: 40 }),
    cold: side({ backlog: 900, eligible: 1000 }),
    sellers: team.sellers.map((one) => ({
      ...one,
      inbound: side(),
      cold: side(),
    })),
    missing_recordings: 0,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (!url.includes("/performance/sellers")) return answer(input, init);
      asked.push(url);
      if (url.includes("on="))
        return yesterday
          ? Response.json(yesterday)
          : new Response("{}", { status: 503 });
      return Response.json({
        ...nobody,
        days: Number(/days=(\d+)/.exec(url)?.[1] ?? 1),
      });
    }),
  );
}

it("says in one line that nobody has called yet, with whom to call and yesterday to beat", async () => {
  width(390);
  noCallsYet(team);
  await mount();
  const quiet = named("From calls to meetings")!;
  expect(quiet.textContent).toContain("No calls yet today");
  const go = [...quiet.querySelectorAll("a")].find(
    (link) => link.textContent === "Who to call",
  )!;
  expect(go.getAttribute("href")).toMatch(/^\/leads\?/);
  expect(go.getAttribute("href")).toContain("view=to_call");
  // Yesterday's own numbers, read for that day and opening that day's calls.
  const last = shiftDay(indiaToday(), -1);
  expect(reads().some((url) => url.includes(`on=${last}`))).toBe(true);
  expect(quiet.querySelector("h3")?.textContent).toBe("Yesterday");
  expect(words(quiet)).toContain("100calls");
  expect(
    quiet.querySelector('a[href*="day=yesterday"]')?.textContent,
  ).toContain("calls");
  // What needs a call still stands; a chart of noughts does not.
  expect(named("Needs attention")).not.toBeNull();
  expect(named("Inbound and Cold")).toBeNull();
});

it("keeps the line when yesterday can't be read or had no calls either", async () => {
  width(390);
  noCallsYet(null);
  await mount();
  expect(host.textContent).toContain("No calls yet today");
  expect(host.textContent).not.toContain("Yesterday");
});

// 23 Dec 2026: after a Sunday the grey room for yesterday closed again and the
// page under it jumped up; the week's last working day fills it now.
it("shows after a day off the last day someone called, and waits in its place the next time", async () => {
  width(390);
  noCallsYet(team);
  const answer = globalThis.fetch;
  const last = shiftDay(indiaToday(), -1);
  const saturday = shiftDay(indiaToday(), -2);
  let called: string | null = saturday;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.includes(`on=${last}`)) {
        asked.push(url);
        return Response.json({ ...team, inbound: side(), cold: side() });
      }
      if (url.includes("/activity/summary")) {
        asked.push(url);
        return Response.json({
          start: shiftDay(indiaToday(), -6),
          today: indiaToday(),
          people: [{ daily: called ? [{ day: called, calls: 9 }] : [] }],
        });
      }
      return answer(input, init);
    }),
  );
  const room = () =>
    document.documentElement.style.getPropertyValue("--sx-room-growthquiet");
  const tall = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.querySelector("h3") ? 290 : 0;
    });
  await mount();
  await settle();
  const quiet = named("From calls to meetings")!;
  expect(quiet.querySelector("h3")?.textContent).toBe(dayName(saturday));
  expect(words(quiet)).toContain("100calls");
  // Its calls are not yesterday's: no step says they are.
  expect(quiet.querySelector('a[href*="day=yesterday"]')).toBeNull();
  expect(reads().some((url) => url.includes(`on=${saturday}`))).toBe(true);
  expect(room()).toBe("290px");

  // Nobody called all week: no room is held on the next opening.
  called = null;
  await act(async () => root.render(<PerformanceView key="again" visual />));
  await settle();
  await settle();
  expect(named("From calls to meetings")!.querySelector("h3")).toBeNull();
  expect(room()).toBe("1px");
  tall.mockRestore();
  document.documentElement.style.removeProperty("--sx-room-growthquiet");
  window.localStorage.removeItem("sx:rooms");
});

it("shows a computer no empty cards before the first call", async () => {
  width(1440);
  noCallsYet(team);
  await mount();
  expect(host.textContent).toContain("No calls yet today");
  expect(host.textContent).toContain("Yesterday");
  expect(host.querySelector('[data-at="sellers"]')).toBeNull();
  expect(host.querySelector('[data-at="hours"]')).toBeNull();
  expect(host.querySelector('[data-at="sides"]')).toBeNull();
  // "86 fewer than yesterday" before anyone has begun is no news.
  expect(host.querySelector('[data-at="outcomes"]')).toBeNull();
});

it("draws no empty dial beside the line when there is no day to beat either", async () => {
  width(1440);
  noCallsYet(null);
  await mount();
  await settle();
  const card = (at: string) => host.querySelector(`[data-at="${at}"]`)!;
  expect(card("funnel").textContent).toContain("No calls yet today");
  // "No first call yet" under an empty dial said the same on a tall card.
  expect(named("Speed to new lead")).toBeNull();
  expect(host.textContent).not.toContain("No first call yet");
  expect(card("speed").querySelector('[data-need="late"]')).not.toBeNull();
  expect(card("speed").parentElement!.hasAttribute("data-line")).toBe(true);
});

it("keeps the dial beside yesterday's picture before the first call", async () => {
  width(1440);
  noCallsYet(team);
  await mount();
  await settle();
  expect(named("Speed to new lead")).not.toBeNull();
  expect(host.querySelector("[data-line]")).toBeNull();
});

// 24 Dec 2026: Calls has no list of a day before yesterday, so "2 calls" there
// opened every call there is, and "Missed calls" opened To Call.
it("opens nothing from an older day's calls, where Calls has no list of that day", async () => {
  width(390);
  await mount();
  expect(
    host.querySelector('a[data-need="missed"]')?.getAttribute("href"),
  ).toBe("/analysis/calls?day=today&team=1&outcome=missed");
  const older = shiftDay(indiaToday(), -3);
  await act(async () =>
    host.querySelector<HTMLButtonElement>(`[data-day="${older}"]`)!.click(),
  );
  await settle();
  const funnel = named("From calls to meetings")!;
  expect(words(funnel)).toContain("calls");
  expect(funnel.querySelector('a[href^="/analysis/calls"]')).toBeNull();
  // The number stays, as a number.
  const missed = host.querySelector('[data-need="missed"]')!;
  expect(missed.tagName).toBe("DIV");
  expect(words(missed)).toContain("3");
});
