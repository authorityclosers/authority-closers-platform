import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));

// The New layout on a computer draws its own Home (pick A); off by default.
const desktopUi = vi.hoisted(() => ({ calm: false }));
vi.mock("../shell/calm/desktop-ui", async (original) => ({
  ...(await original<typeof import("../shell/calm/desktop-ui")>()),
  useDesktopUi: () => desktopUi.calm,
}));

import { SalesHome } from "./sales-home";
import { indiaToday, shiftDay } from "./home-day";
import { resetHomeReads } from "./home-load";
import { setKeptStoreForTests, type KeptStore } from "../shell/kept-data";
import { WorkspaceAccessContext } from "../workspace-access";
import { NoticeCenter } from "../notice-center";
import type { LibrarySubmission } from "../acquisition-client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const outcomes = (scale: number) => ({
  calls: 10 * scale,
  connected: 4 * scale,
  leads_called: 8 * scale,
  interested: 2 * scale,
  won: 1 * scale,
  new_leads: 6 * scale,
  first_call_minutes: 7,
});

const row = (name: string, extra: Record<string, unknown> = {}) => ({
  lead_id: `00000000-0000-4000-8000-${String(name.length).padStart(12, "0")}`,
  revision: 1,
  name,
  company: null,
  city: "Pune",
  language: null,
  interest: null,
  phone_last4: "3210",
  stage: "new",
  stage_label: "New",
  source: "manual",
  source_label: "Added by hand",
  owner_person_id: null,
  owner_name: null,
  why: "New",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-10-22T05:30:00Z",
  attempts: 0,
  calls: 0,
  last_result: null,
  last_result_label: null,
  test_data: false,
  ...extra,
});

const desk = (queue: unknown[]) => ({
  me: { person_id: "p", name: "asha", role: "member", can_manage: false },
  numbers: {
    calls: 5,
    connected: 2,
    talk_seconds: 300,
    follow_ups_done: 1,
    new_assigned: 0,
  },
  counts: {
    open: 3,
    new: 1,
    follow_up_due: 0,
    not_connected: 0,
    later_today: 0,
    unassigned: null,
  },
  queue,
  call_mode: "phone",
  sandbox: false,
  generated_at: "2026-10-22T05:30:00Z",
});

/** An owner's own desk: they manage (Roles B, 27 Oct 2026: edits follow can_manage). */
const owner = <T extends { me: object }>(value: T) => ({
  ...value,
  me: { ...value.me, role: "owner", can_manage: true },
});

let root: Root;
let host: HTMLDivElement;

function answer(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      const key = Object.keys(routes).find((route) =>
        route.endsWith("*")
          ? path.startsWith(route.slice(0, -1))
          : path === route,
      );
      return key
        ? new Response(JSON.stringify(routes[key]))
        : new Response("{}", { status: 404 });
    }),
  );
}

async function mount(
  manager: boolean,
  layout: "v1" | "v2" = "v1",
  recent: LibrarySubmission[] | null = null,
) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <SalesHome manager={manager} layout={layout} recent={recent} />,
    ),
  );
  await act(async () => Promise.resolve());
}

beforeEach(() => {
  window.history.replaceState(null, "", "/dashboard");
  window.localStorage.clear();
  resetHomeReads();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** The team's report, for the four and the slider (fictional numbers). */
const performance = (extra: Record<string, unknown> = {}) => ({
  days: 7,
  start: "2026-10-16",
  end: "2026-10-22",
  current: outcomes(2),
  previous: outcomes(1),
  sellers: [
    {
      person_id: "s1",
      name: "priya example",
      calls: 12,
      connected: 6,
      interested: 3,
      won: 2,
      open_leads: 20,
      late: 1,
    },
  ],
  pipeline: { new: 4, not_connected: 3, follow_up: 2 },
  ...extra,
});

/** One side's figures for the day, all zero unless given (fictional). */
const day = (extra: Record<string, unknown> = {}) => ({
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

/** Today from the Performance engine: one seller, Inbound and Cold apart. */
const effort = (busy: boolean) => ({
  days: 1,
  start: "2026-10-22",
  end: "2026-10-22",
  team: true,
  sellers: [
    {
      person_id: "s1",
      name: "priya example",
      inbound: day(
        busy ? { attempted: 12, connected: 6, talk_seconds: 1500 } : {},
      ),
      cold: day(busy ? { attempted: 5, connected: 1 } : {}),
      breaks: busy
        ? [
            {
              start: "2026-10-22T07:00:00Z",
              end: "2026-10-22T08:15:00Z",
              minutes: 75,
              planned: false,
              approximate: false,
            },
          ]
        : [],
      unplanned_break_minutes: busy ? 75 : 0,
      first_call_at: null,
      last_call_at: null,
      tasks_late: 0,
      missing_recordings: busy ? 1 : 0,
    },
  ],
  inbound: day(
    busy
      ? {
          attempted: 12,
          connected: 6,
          talk_seconds: 1500,
          leads_attempted: 10,
          eligible: 20,
          first_call_minutes: 8,
          late: 1,
          worked_interested: 2,
          reached: 5,
        }
      : {},
  ),
  cold: day(busy ? { attempted: 5, connected: 1, late: 3 } : {}),
  missing_recordings: busy ? 1 : 0,
});

const page = (total: number) => ({
  schema: "lead-desk/1",
  leads: [],
  total,
  next_offset: null,
  stage_counts: {},
  owner_counts: {},
});

/** The lead type's four counts, each the total of the list its card opens;
 *  both types together are asked for by naming none. */
const counts = (
  side: "all" | "inbound" | "cold",
  fresh: number,
  open: number,
  unowned: number,
  late = 0,
) => {
  const only = side === "all" ? "" : `&side=${side}`;
  return {
    [`/v1/lead-desk/leads?scope=team&side=${side === "cold" ? "cold" : "inbound"}&view=to_call&step=new`]:
      page(fresh),
    [`/v1/lead-desk/leads?scope=team${only}&view=all&step=open_leads`]:
      page(open),
    [`/v1/lead-desk/leads?scope=unassigned${only}`]: page(unowned),
    [`/v1/lead-desk/leads?scope=team${only}&due=late&view=to_call&offset=100000`]:
      page(late),
  };
};

/** The team's leads by stage, and by stage again for those past their next
 *  step: what the money card adds up, at ₹1 lakh a sale. */
const stages = (
  all: Record<string, number>,
  late: Record<string, number> = {},
) => ({
  "/v1/lead-desk/leads?scope=team&test=none&worth=1&offset=100000": {
    ...page(0),
    stage_counts: all,
  },
  "/v1/lead-desk/leads?scope=team&due=late&view=to_call&worth=1&offset=100000":
    {
      ...page(Object.values(late).reduce((sum, count) => sum + count, 0)),
      stage_counts: late,
    },
  "/v1/lead-desk/revenue/targets": {
    revision: 1,
    can_manage: true,
    sellers: [],
    typical_deal: 100_000,
  },
});

const LEADS = ["new", "open", "late", "unowned"];
const figures = () => {
  const all = Array.from(host.querySelectorAll("[data-figure]"), (figure) => [
    figure.getAttribute("data-figure"),
    figure.querySelector("strong")?.textContent,
    figure.hasAttribute("data-red"),
  ]);
  // The Leads page puts the worst first (11 Dec 2026); read its figures in
  // their usual order, then the other pages' as drawn.
  const leads = all
    .filter(([key]) => LEADS.includes(key as string))
    .sort(
      ([a], [b]) => LEADS.indexOf(a as string) - LEADS.indexOf(b as string),
    );
  return [...leads, ...all.filter(([key]) => !LEADS.includes(key as string))];
};

// Owner and Dipak, 31 Oct 2026: the team's floor, one lead type at a time,
// counts not shares, today's calls, what needs the owner, each seller's day.
it("keeps every part of Home apart from the others, before and after Team | Me", async () => {
  const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/team": team({ new: 4, not_connected: 3, won: 3 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    ...counts("all", 4, 18, 2, 9),
  });
  await mount(true);
  for (const name of ["Me", "Team", "Me"]) {
    const option = [...host.querySelectorAll('[role="radio"]')].find(
      (radio) => radio.textContent?.trim() === name,
    ) as HTMLElement | undefined;
    expect(option).toBeTruthy();
    await act(async () => option?.click());
  }
  const twice = said.mock.calls.filter(([message]) =>
    String(message).includes("same key"),
  );
  said.mockRestore();
  expect(twice).toEqual([]);
});

it("gives an owner both lead types first, then either one alone", async () => {
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/team": team({ new: 4, not_connected: 3, won: 3 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    "/v1/lead-desk/tasks?view=today": { tasks: [], counts: {} },
    "/v1/lead-desk/tasks?view=overdue": { tasks: [], counts: {} },
    ...counts("all", 4, 18, 2, 9),
    ...counts("inbound", 4, 7, 2, 6),
    ...counts("cold", 9, 11, 0, 3),
    ...stages(
      { new: 4, not_connected: 3, interested: 5, won: 3 },
      { new: 8, interested: 1 },
    ),
  });
  await mount(true);
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  const chosen = () =>
    host.querySelector('[aria-label="Lead type"] [aria-checked=true]')
      ?.textContent;
  const pick = async (word: string) => {
    const radio = Array.from(host.querySelectorAll("[role=radio]")).find(
      (one) => one.textContent === word,
    ) as HTMLElement;
    await act(async () => radio.click());
    await act(async () => Promise.resolve());
    await act(async () => Promise.resolve());
  };
  const links = () =>
    ["new", "open", "late", "unowned"].map((key) =>
      host.querySelector(`a[data-figure=${key}]`)?.getAttribute("href"),
    );
  const jobs = () =>
    Array.from(
      host.querySelectorAll('[data-look="todo"] [data-need]'),
      (need) => need.getAttribute("data-need"),
    );
  expect(host.querySelector("h2")?.textContent).toBe("Today");
  // The money in the team's leads, each lead once: 3 not connected and 9 late
  // are slipping, 5 interested less the one of them that is late can come.
  const money = host.querySelector("[data-money]");
  expect(money?.textContent).toContain("Estimate");
  expect(money?.textContent).toContain("₹60,000Slipping away");
  expect(money?.textContent).toContain("₹20,000Can still come");
  // Both types together: each number is its list's own total, the late ones
  // too (9, never the desk's own count of 1 + 3).
  expect(chosen()).toBe("All");
  expect(figures().slice(0, 4)).toEqual([
    ["new", "4", true],
    ["open", "18", false],
    ["late", "9", true],
    ["unowned", "2", true],
  ]);
  expect(links()).toEqual([
    "/leads?view=to_call&step=new&side=inbound",
    "/leads?view=all&step=open_leads&side=all",
    "/leads?tab=all&due=late&side=all",
    "/leads?tab=all&stage=open&who=unassigned&side=all",
  ]);
  expect(
    figures()
      .slice(4, 8)
      .map(([key, value]) => [key, value]),
  ).toEqual([
    ["tried", "17"],
    ["connected", "7"],
    ["not_connected", "10"],
    ["talk", "25 min"],
  ]);
  // Speed and the period's outcomes live on Growth (owner, 11 Dec 2026: Home
  // is what to do now).
  expect(host.querySelector("[data-figure=first_call]")).toBeNull();
  // Needs you now, worst first; a missing recording is not a missed call.
  expect(jobs()).toEqual(["late", "fresh", "unowned", "gaps", "recordings"]);
  // Calls with no recording opens those calls, not every connected one.
  expect(
    host.querySelector(
      'a[href="/analysis/calls?day=today&team=1&outcome=no_recording"]',
    ),
  ).not.toBeNull();
  // Each seller's card: the unexplained hour-long gap as its chip (owner's
  // pick B, 11 Dec 2026).
  const seller = host.querySelector('[aria-label="Each seller today"] a');
  expect(seller?.textContent?.toLowerCase()).toContain("priya example");
  expect(seller?.querySelector("[data-gap]")?.textContent).toBe(
    "Longest gap 1 h 15 min",
  );
  // How sales are going moved to Growth, and its report is not read here.
  expect(host.textContent).not.toContain("How sales are going");
  expect(host.querySelector("[data-tile]")).toBeNull();
  const asked = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
  expect(asked.filter((path) => path.includes("reports/performance"))).toEqual(
    [],
  );
  // Recent calls left Home (Dipak's handoff).
  expect(host.querySelector('[aria-label="Recent"]')).toBeNull();
  const buttons = Array.from(
    host.querySelectorAll("button"),
    (button) => button.textContent,
  );
  expect(buttons).toContain("Controls");
  expect(buttons).toContain("Me");
  // The team's size comes from the day's own read.
  expect(host.querySelector('a[href="/settings/team"]')?.textContent).toBe(
    "1Your team",
  );
  expect(host.querySelector('a[href="/reports"]')).not.toBeNull();
  // The owner's own work, none today: one line with Add task, no empty cards.
  const own = host.querySelector('[aria-label="My tasks"]');
  expect(own?.textContent).toContain("No tasks or follow-ups today");
  expect(buttons).toContain("Add task");
  expect(host.querySelector("[data-clear-tile]")).toBeNull();

  // Inbound alone.
  await pick("Inbound");
  expect(window.location.search).toBe("?side=inbound");
  expect(figures().slice(0, 4)).toEqual([
    ["new", "4", true],
    ["open", "7", false],
    ["late", "6", true],
    ["unowned", "2", true],
  ]);
  expect(links()).toEqual([
    "/leads?view=to_call&step=new&side=inbound",
    "/leads?view=all&step=open_leads&side=inbound",
    "/leads?tab=all&due=late&side=inbound",
    "/leads?tab=all&stage=open&who=unassigned&side=inbound",
  ]);

  // Cold: Unworked, never mixed with Inbound.
  await pick("Cold");
  expect(window.location.search).toBe("?side=cold");
  expect(figures().slice(0, 4)).toEqual([
    ["new", "9", true],
    ["open", "11", false],
    ["late", "3", true],
    ["unowned", "0", false],
  ]);
  expect(host.querySelector("a[data-figure=new]")?.textContent).toContain(
    "Unworked",
  );
  expect(host.querySelector("a[data-figure=new]")?.getAttribute("href")).toBe(
    "/leads?view=to_call&step=new&side=cold",
  );
  expect(jobs()).toEqual(["late", "gaps", "recordings"]);
  await pick("All");
  expect(window.location.search).toBe("");
});

// 22 Dec 2026: with a test lead among the late ones, "Overdue follow-ups" said
// one more than the money card beside it and the list both open.
it("says one overdue number on Home, the length of the list it opens", async () => {
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/team": team({ new: 4, not_connected: 3, won: 3 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    ...counts("all", 4, 18, 2, 9),
    ...stages({ new: 4, not_connected: 3 }, { new: 8, interested: 1 }),
    // Every late lead, the test one too: not what that list shows.
    "/v1/lead-desk/leads?scope=team&due=late": page(10),
  });
  await mount(true);
  for (let turn = 0; turn < 4; turn += 1)
    await act(async () => Promise.resolve());
  const late = host.querySelector("a[data-figure=late]");
  const money = host.querySelector('[data-money] [data-cell="late"] a');
  expect(late?.querySelector("strong")?.textContent).toBe("9");
  expect(money?.querySelector("b")?.textContent).toBe("9");
  expect(late?.getAttribute("href")).toBe(money?.getAttribute("href"));
});

// 22 Dec 2026: the ring at nought and a row of noughts said nothing; and an
// empty side said "All clear" while the other still had leads.
it("says a day has no calls in one line, and never calls one side all clear while the other has leads", async () => {
  const quiet = effort(false);
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/performance/sellers*": {
      ...quiet,
      cold: day({ eligible: 11 }),
    },
    ...counts("all", 0, 11, 0),
    ...counts("inbound", 0, 0, 0),
    ...counts("cold", 0, 11, 0),
  });
  await mount(true);
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  expect(host.textContent).toContain("No calls yet");
  expect(host.querySelector("[data-deck]")).toBeNull();
  expect(host.querySelector('a[href="/leads?view=to_call&side=all"]')).not.toBe(
    null,
  );
  expect(host.textContent).toContain("Nothing waiting");
  expect(host.textContent).not.toContain("All clear");
  const inbound = Array.from(host.querySelectorAll("[role=radio]")).find(
    (radio) => radio.textContent === "Inbound",
  ) as HTMLElement;
  await act(async () => inbound.click());
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  expect(host.textContent).toContain("Nothing waiting on Inbound");
  expect(host.textContent).not.toContain("All clear");
  const other = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "See Cold",
  )!;
  await act(async () => other.click());
  expect(window.location.search).toBe("?side=cold");
});

/** Every path asked of the server so far. */
const asked = () =>
  vi.mocked(globalThis.fetch).mock.calls.map(([input]) => String(input));

/** Lets a few reads that follow one another finish. */
const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1)
    await act(async () => Promise.resolve());
};

// 23 Dec 2026: every morning the New layout's Home opened on a tall card with
// one line in it. It shows how the last day with calls went, past a day off.
it("shows a computer how the last day went until today's first call, and opens it", async () => {
  desktopUi.calm = true;
  const yesterday = shiftDay(indiaToday(), -1);
  const before = shiftDay(indiaToday(), -2);
  const seller = "/v1/lead-desk/performance/sellers?days=1";
  try {
    answer({
      "/v1/lead-desk": owner(desk([])),
      "/v1/lead-desk/team": team({ new: 4 }),
      [seller]: effort(false),
      [`${seller}&on=${yesterday}`]: effort(false),
      [`${seller}&on=${before}`]: effort(true),
      ...counts("all", 4, 7, 2),
    });
    await mount(true);
    await settle();
    const card = host.querySelector('[aria-label^="Today\'s calls"]')!;
    expect(card.textContent).toContain("No calls yet");
    expect(card.textContent).toContain("Who to call");
    const told = Array.from(card.querySelectorAll("dl > div"), (cell) => [
      cell.querySelector("dt")?.textContent,
      cell.querySelector("dd")?.textContent,
    ]);
    expect(told.slice(0, 3)).toEqual([
      ["Connected", "7"],
      ["Calls tried", "17"],
      ["Not connected", "10"],
    ]);
    // Each seller's row says how that day went for them, never a row of noughts.
    const sellers = host.querySelector('[aria-labelledby="sellers-title"]')!;
    expect(sellers.querySelector("h2")!.textContent).toMatch(
      /^Each seller · 2 days ago.*None of \d+ started today$/,
    );
    const cells = Array.from(
      sellers.querySelectorAll("tbody tr:first-child td"),
      (cell) => cell.textContent,
    );
    expect(Number(cells[1])).toBeGreaterThan(0);
    for (const cell of sellers.querySelectorAll("tbody td"))
      expect(cell.textContent).not.toMatch(/^0/);
    const day = Array.from(card.querySelectorAll("button")).find(
      (button) => button.textContent === "2 days ago",
    )!;
    await act(async () => day.click());
    expect(window.location.search).toBe(`?day=${before}`);
  } finally {
    desktopUi.calm = false;
  }
});

// 23 Dec 2026: after a day off the days before it were asked one after another.
it("asks yesterday first, then the days before it together, and has the day at once next time", async () => {
  desktopUi.calm = true;
  const ago = (days: number) => shiftDay(indiaToday(), -days);
  const seller = "/v1/lead-desk/performance/sellers?days=1";
  const back = () =>
    asked()
      .filter((path) => path.includes("&on="))
      .map((path) => path.split("&on=")[1]);
  const shown = () =>
    host.querySelector('[aria-label^="Today\'s calls"] dl')?.textContent;
  try {
    answer({
      "/v1/lead-desk?fresh=1": owner(desk([])),
      "/v1/lead-desk/team": team({ new: 4 }),
      [seller]: effort(false),
      [`${seller}&on=${ago(1)}`]: effort(false),
      [`${seller}&on=${ago(3)}`]: effort(true),
      ...counts("all", 4, 7, 2),
    });
    const network = vi.mocked(globalThis.fetch).getMockImplementation()!;
    // The nearer of the days before yesterday answers last.
    let nearer!: () => void;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith(`&on=${ago(2)}`)) {
        await new Promise<void>((resolve) => (nearer = resolve));
        return new Response(JSON.stringify(effort(false)));
      }
      return network(input, init);
    });
    await mount(true);
    await settle();
    expect(back()).toEqual([ago(1), ago(2), ago(3), ago(4)]);
    expect(shown()).toBe("");
    await act(async () => nearer());
    await settle();
    expect(shown()).toContain("Connected7");
    const before = shown();
    // Home left and opened again: that day stands there from the first moment.
    await act(async () => root.unmount());
    host.remove();
    vi.mocked(globalThis.fetch).mockImplementation(() => new Promise(() => {}));
    await mount(true);
    expect(shown()).toBe(before);
  } finally {
    desktopUi.calm = false;
  }
});

it("looks back four days at most, and a phone asks for none of them", async () => {
  const seller = "/v1/lead-desk/performance/sellers";
  const routes = {
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/team": team({ new: 4 }),
    [`${seller}*`]: effort(false),
    ...counts("all", 4, 7, 2),
  };
  const back = () => asked().filter((path) => path.includes("&on="));
  answer(routes);
  await mount(true);
  await settle();
  expect(host.textContent).toContain("No calls yet");
  expect(back()).toEqual([]);
  await act(async () => root.unmount());
  host.remove();
  resetHomeReads();
  desktopUi.calm = true;
  try {
    answer(routes);
    await mount(true);
    await settle();
    expect(back()).toHaveLength(4);
    const card = host.querySelector('[aria-label^="Today\'s calls"]')!;
    expect(card.querySelector("dl")).toBeNull();
    expect(card.textContent).toBe("No calls yetWho to call");
  } finally {
    desktopUi.calm = false;
  }
});

// 23 Dec 2026: with a past day chosen, its numbers stood under "Calling today"
// (or "Today" on a phone) and opened today's calls.
it.each([
  ["a computer", true],
  ["a phone", false],
])("names a chosen day and opens its own calls on %s", async (_, calm) => {
  desktopUi.calm = calm;
  const yesterday = shiftDay(indiaToday(), -1);
  try {
    window.history.replaceState(null, "", `/dashboard?day=${yesterday}`);
    answer({
      "/v1/lead-desk": owner(desk([])),
      "/v1/lead-desk/team": team({ new: 4 }),
      "/v1/lead-desk/performance/sellers*": effort(true),
      ...counts("all", 4, 7, 2),
    });
    await mount(true);
    await settle();
    const named = calm
      ? host.querySelector("[aria-label=Yesterday] h3")
      : host.querySelector("[role=tab]");
    expect(named?.textContent).toBe("Yesterday");
    expect(host.textContent).not.toContain("Calling today");
    const links = Array.from(
      host.querySelectorAll('a[href^="/analysis/calls"]'),
      (link) => link.getAttribute("href"),
    );
    expect(links.length).toBeGreaterThan(3);
    for (const link of links) expect(link).toContain("day=yesterday");
  } finally {
    desktopUi.calm = false;
  }
});

it("opens no list for an older day, which Calls cannot show by itself", async () => {
  desktopUi.calm = true;
  const older = shiftDay(indiaToday(), -9);
  try {
    window.history.replaceState(null, "", `/dashboard?day=${older}`);
    answer({
      "/v1/lead-desk": owner(desk([])),
      "/v1/lead-desk/team": team({ new: 4 }),
      "/v1/lead-desk/performance/sellers*": effort(true),
      ...counts("all", 4, 7, 2),
    });
    await mount(true);
    await settle();
    expect(host.querySelector("[data-tile=connected] b")?.textContent).toBe(
      "7",
    );
    expect(host.querySelectorAll("a[data-tile]")).toHaveLength(0);
    expect(host.querySelector('a[href^="/analysis/calls?day="]')).toBeNull();
  } finally {
    desktopUi.calm = false;
  }
});

// The money in the team's leads stands on both: a phone's lights up once, a
// computer's stays calm, and each count opens the list it counts.
it.each([
  ["a phone", false],
  ["a computer", true],
])("draws the money in the team's leads for %s", async (_, wide) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/team": team({ new: 4, not_connected: 3, won: 3 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    ...counts("all", 4, 7, 2),
    ...stages({ new: 4, not_connected: 3, won: 3 }),
  });
  await mount(true);
  for (let turn = 0; turn < 4; turn += 1)
    await act(async () => Promise.resolve());
  const money = host.querySelector("[data-money]")!;
  expect(money.textContent).toContain("₹15,000Slipping away");
  expect(money.querySelector("canvas") !== null).toBe(!wide);
  // Only what is there to open is a link.
  expect(
    Array.from(money.querySelectorAll("a"), (link) => [
      link.getAttribute("href"),
      link.querySelector("b")?.textContent,
    ]),
  ).toEqual([["/leads?tab=all&stage=not_connected&test=none&side=all", "3"]]);
});

// Phone personas on v1.21 (31 Oct 2026): an organisation on older stages has no
// "open_leads", and its Open leads card said 0 and opened "No leads match". Each
// lead card opens its stage as the server found it by meaning; a card whose
// meaning the organisation lacks is left out, never a raw key.
const withStages = (open_key: string | null) => {
  const keys = { new_key: "enquiry", open_key, upcoming: [] };
  return { ...owner(desk([])), sides: { inbound: keys, cold: keys } };
};

// Owner's pick A (desktop bench, 12 Dec 2026): on a computer in the New
// layout, four equal number boxes and each seller in one plain table.
it("gives the New layout on a computer four number boxes and a seller table", async () => {
  desktopUi.calm = true;
  try {
    // The New layout reads the desk fresh (?fresh=1): answer both reads.
    answer({
      "/v1/lead-desk": owner(desk([])),
      "/v1/lead-desk?fresh=1": owner(desk([])),
      "/v1/lead-desk/reports/performance*": performance(),
      "/v1/lead-desk/team": team({ new: 4, not_connected: 3, won: 3 }),
      "/v1/lead-desk/performance/sellers*": effort(true),
      ...counts("all", 4, 18, 2),
    });
    await mount(true);
    for (let tick = 0; tick < 6; tick += 1)
      await act(async () => Promise.resolve());
    expect(
      Array.from(host.querySelectorAll("a[data-tile]"), (tile) => [
        tile.getAttribute("data-tile"),
        tile.querySelector("b")?.textContent,
      ]),
    ).toEqual([
      ["connected", "7"],
      ["tried", "17"],
      ["not_connected", "10"],
      ["talk", "25 min"],
    ]);
    // No swipe deck on a computer: the seller table instead.
    expect(host.querySelector("[data-deck]")).toBeNull();
    const rows = Array.from(
      host.querySelectorAll("table tbody tr"),
      (row) => row.querySelector("strong")?.textContent,
    );
    expect(rows.join(" ").toLowerCase()).toContain("priya example");
  } finally {
    desktopUi.calm = false;
  }
});

// Owner's Me pick (desktop bench, 12 Dec 2026): on a computer in the New
// layout, Me is the Work inbox, with no Call button (calls are on the phone).
it("gives Me on a computer the Work inbox and no Call button", async () => {
  desktopUi.calm = true;
  try {
    const mineDesk = owner(
      desk([
        row("ravi sample"),
        row("meera follow", {
          stage: "follow_up",
          stage_label: "Follow-up",
          why: "Follow-up due",
          why_kind: "due",
          next_action_at: "2026-10-22T04:30:00Z",
          overdue: true,
        }),
      ]),
    );
    answer({
      "/v1/lead-desk": mineDesk,
      "/v1/lead-desk?fresh=1": mineDesk,
      "/v1/lead-desk/reports/performance*": performance(),
      "/v1/lead-desk/sides?scope=mine": { inbound: true, cold: false },
      "/v1/lead-desk/tasks?view=today": { tasks: [], counts: {} },
      "/v1/lead-desk/tasks?view=overdue": { tasks: [], counts: {} },
    });
    await mount(true);
    const mine = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "Me",
    )!;
    await act(async () => mine.click());
    for (let tick = 0; tick < 6; tick += 1)
      await act(async () => Promise.resolve());
    const tabs = Array.from(
      host.querySelectorAll('[data-me-desk] [role="tab"] span'),
      (tab) => tab.textContent,
    );
    expect(tabs).toEqual(["Priority", "First calls", "Follow-ups", "Tasks"]);
    // Priority: the overdue follow-up first, then the first call.
    const names = Array.from(
      host.querySelectorAll("#me-inbox-panel li b"),
      (name) => name.textContent?.toLowerCase(),
    );
    expect(names.slice(0, 2)).toEqual(["meera follow", "ravi sample"]);
    expect(host.textContent).not.toContain("Call now");
    expect(host.textContent).not.toContain("Next action");
    const first = Array.from(host.querySelectorAll('[role="tab"]')).find(
      (tab) => tab.textContent?.startsWith("First calls"),
    ) as HTMLButtonElement;
    await act(async () => first.click());
    expect(
      Array.from(host.querySelectorAll("#me-inbox-panel li b"), (name) =>
        name.textContent?.toLowerCase(),
      ),
    ).toEqual(["ravi sample"]);
  } finally {
    desktopUi.calm = false;
  }
});

// Me on a computer, New layout: one day's work told once. The next lead stands
// in the inbox also when the day's queue left it out, each number is the length
// of the list it opens, and what is planned for tomorrow is no work for today.
const sideDay = (extra: Record<string, unknown> = {}) => ({
  counts: { new: 0, open_leads: 0, follow_ups_today: 0 },
  numbers: desk([]).numbers,
  numbers_week: desk([]).numbers,
  numbers_month: desk([]).numbers,
  to_call_today: { left: 0, called: 0 },
  next_lead: null,
  upcoming: [],
  new_key: "new",
  open_key: null,
  ...extra,
});

const FOLLOW_UPS =
  "/v1/lead-desk/leads?scope=mine&side=inbound&view=follow_ups&fresh=1&offset=100000";

async function mountMyDesk(
  inbound: Record<string, unknown>,
  planned: number | null = 0,
  tasks: unknown[] = [],
) {
  const mine = {
    ...desk([]),
    sides: { inbound: sideDay(inbound), cold: sideDay() },
  };
  answer({
    "/v1/lead-desk": mine,
    "/v1/lead-desk?fresh=1": mine,
    "/v1/lead-desk/sides?scope=mine": { inbound: true, cold: false },
    "/v1/lead-desk/tasks?view=today": { tasks, counts: {} },
    "/v1/lead-desk/tasks?view=overdue": { tasks: [], counts: {} },
    ...(planned === null ? {} : { [FOLLOW_UPS]: page(planned) }),
  });
  await mount(false);
  for (let tick = 0; tick < 8; tick += 1)
    await act(async () => Promise.resolve());
}

const inboxTab = (word: string) =>
  Array.from(
    host.querySelectorAll<HTMLButtonElement>('[data-me-desk] [role="tab"]'),
  ).find((tab) => tab.textContent?.startsWith(word))!;
const nextUp = () =>
  (
    host.querySelector('[data-sx-feature="home_me_desk_next_name"]')
      ?.parentElement?.textContent ?? ""
  ).toLowerCase();
const inboxNames = () =>
  Array.from(host.querySelectorAll("#me-inbox-panel li b"), (name) =>
    name.textContent?.toLowerCase(),
  );

it("shows a seller's next lead in the Work inbox and counts the list it opens", async () => {
  desktopUi.calm = true;
  try {
    await mountMyDesk({
      counts: { new: 3, open_leads: 0, follow_ups_today: 0 },
      next_lead: row("umesh sample"),
    });
    // Next up says it; Priority says only what else waits.
    expect(nextUp()).toContain("umesh sample");
    expect(inboxNames()).toEqual([]);
    expect(host.querySelector("#me-inbox-panel")?.textContent).toContain(
      "2 more first calls waiting. Open the full list to see them.",
    );
    expect(inboxTab("First calls").textContent).toBe("First calls3");
    await act(async () => inboxTab("First calls").click());
    expect(inboxNames()).toEqual(["umesh sample"]);
    expect(host.querySelector("#me-inbox-panel")?.textContent).toContain(
      "Showing 1 of 3",
    );
  } finally {
    desktopUi.calm = false;
  }
});

// The day's queue stops at 30 leads of both types: a long Cold list fills it, and
// Needs attention then showed one lead while four follow-ups were late.
it("keeps every late lead in Needs attention when the day's queue is full", async () => {
  desktopUi.calm = true;
  try {
    const late = (name: string, id: number) => ({
      ...row(name, {
        stage: "follow_up",
        stage_label: "Follow-up",
        why: "Follow-up due",
        why_kind: "due",
        next_action_at: "2026-10-22T04:30:00Z",
        overdue: true,
      }),
      lead_id: `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    });
    const mine = {
      ...desk(
        Array.from({ length: 30 }, (_, at) => ({
          ...row(`cold ${at}`),
          lead_id: `20000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
          side: "cold",
        })),
      ),
      sides: {
        inbound: sideDay({
          counts: { new: 0, open_leads: 0, follow_ups_today: 4 },
          next_lead: late("asha late", 1),
        }),
        cold: sideDay(),
      },
    };
    answer({
      "/v1/lead-desk": mine,
      "/v1/lead-desk?fresh=1": mine,
      "/v1/lead-desk/sides?scope=mine": { inbound: true, cold: true },
      "/v1/lead-desk/tasks?view=today": { tasks: [], counts: {} },
      "/v1/lead-desk/tasks?view=overdue": { tasks: [], counts: {} },
      [FOLLOW_UPS]: page(4),
      "/v1/lead-desk/leads?scope=mine&side=inbound&due=late&view=to_call&fresh=1":
        {
          ...page(4),
          leads: ["asha late", "bina late", "chetan late", "divya late"].map(
            (name, at) => late(name, at + 1),
          ),
        },
    });
    await mount(false);
    for (let tick = 0; tick < 8; tick += 1)
      await act(async () => Promise.resolve());
    expect(nextUp()).toContain("asha late");
    expect(inboxNames()).toEqual(["bina late", "chetan late", "divya late"]);
  } finally {
    desktopUi.calm = false;
  }
});

const hoursAgo = (hours: number) =>
  new Date(Date.now() - (hours * 60 + 5) * 60_000).toISOString();

it("says how late each lead is, not the same red word on every line", async () => {
  desktopUi.calm = true;
  try {
    const waits = (
      name: string,
      id: number,
      extra: Record<string, unknown>,
    ) => ({
      ...row(name, { overdue: true, ...extra }),
      lead_id: `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    });
    const follow = (hours: number) => ({
      stage: "follow_up",
      stage_label: "Interested",
      why: "Interested due",
      why_kind: "due",
      next_action_at: hoursAgo(hours),
    });
    const mine = {
      ...desk([
        waits("asha late", 1, follow(5)),
        waits("bina late", 2, follow(50)),
        waits("chetan new", 3, { side: "inbound", created_at: hoursAgo(8) }),
      ]),
      sides: {
        inbound: sideDay({ next_lead: waits("asha late", 1, follow(5)) }),
        cold: sideDay(),
      },
    };
    answer({
      "/v1/lead-desk": mine,
      "/v1/lead-desk?fresh=1": mine,
      "/v1/lead-desk/sides?scope=mine": { inbound: true, cold: false },
      "/v1/lead-desk/tasks?view=today": { tasks: [], counts: {} },
      "/v1/lead-desk/tasks?view=overdue": { tasks: [], counts: {} },
      [FOLLOW_UPS]: page(2),
    });
    await mount(false);
    for (let tick = 0; tick < 8; tick += 1)
      await act(async () => Promise.resolve());
    expect(nextUp()).toContain("asha late");
    expect(nextUp()).toContain("5 h late");
    expect(inboxNames()).toEqual(["bina late", "chetan new"]);
    const inbox = host.querySelector("#me-inbox-panel")!.textContent!;
    expect(inbox).toContain("2 days late");
    expect(inbox).toContain("Waiting 8 h");
    expect(host.querySelector("[data-me-desk]")!.textContent).not.toContain(
      "Overdue",
    );
  } finally {
    desktopUi.calm = false;
  }
});

it("leaves a call still ahead today to Upcoming follow-ups, and Next up's to Next up", async () => {
  desktopUi.calm = true;
  const clock = vi.spyOn(Date, "now");
  try {
    const now = new Date();
    now.setHours(12, 0, 0, 0);
    clock.mockReturnValue(now.getTime());
    const at = (name: string, id: number, minutes: number) => ({
      ...row(name, {
        stage: "follow_up",
        stage_label: "Interested",
        why: "Follow-up",
        why_kind: "later",
        next_action_at: new Date(
          now.getTime() + minutes * 60_000,
        ).toISOString(),
      }),
      lead_id: `10000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    });
    const soon = at("lalit sample", 1, 20);
    const next = at("kiran sample", 2, 40);
    await mountMyDesk(
      {
        counts: { new: 0, open_leads: 0, follow_ups_today: 2 },
        next_lead: next,
        upcoming: [soon, next],
      },
      2,
    );
    expect(nextUp()).toContain("kiran sample");
    expect(inboxNames()).toEqual([]);
    expect(host.querySelector("#me-inbox-panel")?.textContent).toContain(
      "Nothing else right now.",
    );
    const day = host
      .querySelector('[data-rail="me"] [data-plate="today"]')!
      .textContent!.toLowerCase();
    expect(day).toContain("lalit sample");
    expect(day).not.toContain("kiran sample");
  } finally {
    clock.mockRestore();
    desktopUi.calm = false;
  }
});

it("leaves tomorrow's follow-up out of Needs attention and draws no empty plan", async () => {
  desktopUi.calm = true;
  try {
    const later = new Date(Date.now() + 2 * 24 * 3600_000).toISOString();
    await mountMyDesk(
      {
        upcoming: [
          row("lalit sample", {
            stage: "follow_up",
            stage_label: "Interested",
            why: "Interested",
            why_kind: "open",
            next_action_at: later,
          }),
        ],
      },
      1,
    );
    expect(inboxNames()).toEqual([]);
    expect(inboxTab("Follow-ups").textContent).toBe("Follow-ups1");
    await act(async () => inboxTab("Follow-ups").click());
    expect(inboxNames()).toEqual(["lalit sample"]);
    // Its time stands once in the row.
    const line = host.querySelector("#me-inbox-panel li")!.textContent!;
    expect(line.match(/:\d\d/g)).toHaveLength(1);
    // A day with nothing in it takes no room.
    expect(
      host.querySelector<HTMLElement>('[data-rail="me"] [data-plate="today"]')
        ?.hidden,
    ).toBe(true);
    expect(host.textContent).not.toContain("No tasks today");
  } finally {
    desktopUi.calm = false;
  }
});

it("tells a task still to come once, in the day's list", async () => {
  desktopUi.calm = true;
  try {
    await mountMyDesk({ next_lead: row("umesh sample") }, 0, [
      {
        task_id: "30000000-0000-4000-8000-000000000001",
        lead_id: null,
        lead_name: null,
        kind: "other",
        title: "Print the brochure",
        status: "open",
        revision: 1,
        overdue: false,
        starts_at: new Date(Date.now() + 60_000).toISOString(),
      },
    ]);
    // Next up holds the call; the task stands in the day's list alone.
    expect(inboxNames()).toEqual([]);
    expect(host.querySelector("#me-inbox-panel")?.textContent).toContain(
      "Nothing else right now.",
    );
    expect(host.textContent!.split("Print the brochure")).toHaveLength(2);
    await act(async () => inboxTab("Tasks").click());
    expect(host.querySelector("#me-inbox-panel")!.textContent).toContain(
      "Print the brochure",
    );
  } finally {
    desktopUi.calm = false;
  }
});

it("counts the Follow-ups list its link opens, not the few follow-ups Home holds", async () => {
  desktopUi.calm = true;
  try {
    await mountMyDesk(
      {
        counts: { new: 0, open_leads: 9, follow_ups_today: 2 },
        upcoming: [
          row("lalit sample", {
            stage: "follow_up",
            next_action_at: new Date(Date.now() + 48 * 3600_000).toISOString(),
          }),
        ],
      },
      9,
    );
    expect(inboxTab("Follow-ups").textContent).toBe("Follow-ups9");
    await act(async () => inboxTab("Follow-ups").click());
    const panel = host.querySelector("#me-inbox-panel")!;
    expect(panel.textContent).toContain("Showing 1 of 9");
    expect(panel.querySelector("header a")?.getAttribute("href")).toBe(
      "/leads?view=follow_ups&who=mine&side=inbound",
    );
  } finally {
    desktopUi.calm = false;
  }
});

it("says what waits when the day's queue holds none of a tab's leads", async () => {
  desktopUi.calm = true;
  try {
    await mountMyDesk(
      { counts: { new: 5, open_leads: 0, follow_ups_today: 0 } },
      1,
    );
    const panel = () => host.querySelector("#me-inbox-panel")!.textContent;
    const fives = "5 first calls waiting. Open the full list to see them.";
    // Needs attention holds first calls too.
    expect(panel()).toContain(fives);
    await act(async () => inboxTab("First calls").click());
    expect(panel()).toContain(fives);
    await act(async () => inboxTab("Follow-ups").click());
    expect(panel()).toContain(
      "1 follow-up planned. Open the full list to see it.",
    );
    expect(panel()).not.toContain("Nothing here right now");
    expect(panel()).not.toContain("Showing 0");
    await act(async () => inboxTab("Tasks").click());
    expect(panel()).toContain("Nothing here right now.");
  } finally {
    desktopUi.calm = false;
  }
});

it("says nothing is here only when the tab's number is 0", async () => {
  desktopUi.calm = true;
  try {
    await mountMyDesk({});
    for (const word of ["Priority", "First calls", "Follow-ups", "Tasks"]) {
      await act(async () => inboxTab(word).click());
      expect(host.querySelector("#me-inbox-panel")?.textContent).toContain(
        "Nothing here right now.",
      );
    }
  } finally {
    desktopUi.calm = false;
  }
});

it("gives no Follow-ups number when its list didn't load", async () => {
  desktopUi.calm = true;
  try {
    await mountMyDesk({}, null);
    expect(inboxTab("Follow-ups").textContent).toBe("Follow-ups–");
    await act(async () => inboxTab("Follow-ups").click());
    expect(host.querySelector("#me-inbox-panel")?.textContent).toContain(
      "Follow-ups didn't load.",
    );
  } finally {
    desktopUi.calm = false;
  }
});

it("opens each lead card's stage as the server found it by meaning", async () => {
  answer({
    "/v1/lead-desk": withStages("contacted"),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/team": team({ new: 2 }),
    "/v1/lead-desk/performance/sellers*": effort(false),
    "/v1/lead-desk/leads?scope=team&side=inbound&view=to_call&step=enquiry":
      page(2),
    "/v1/lead-desk/leads?scope=team&view=all&step=contacted": page(5),
    "/v1/lead-desk/leads?scope=unassigned": page(0),
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&offset=100000":
      page(0),
  });
  await mount(true);
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  expect(figures().slice(0, 2)).toEqual([
    ["new", "2", true],
    ["open", "5", false],
  ]);
  expect(
    ["new", "open"].map((key) =>
      host.querySelector(`a[data-figure=${key}]`)?.getAttribute("href"),
    ),
  ).toEqual([
    "/leads?view=to_call&step=enquiry&side=inbound",
    "/leads?view=all&step=contacted&side=all",
  ]);
});

it("leaves out Open leads where the organisation has no such stage", async () => {
  answer({
    "/v1/lead-desk": withStages(null),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/team": team({ new: 2 }),
    "/v1/lead-desk/performance/sellers*": effort(false),
    "/v1/lead-desk/leads?scope=team&side=inbound&view=to_call&step=enquiry":
      page(2),
    "/v1/lead-desk/leads?scope=unassigned": page(0),
    "/v1/lead-desk/leads?scope=team&due=late&view=to_call&offset=100000":
      page(0),
  });
  await mount(true);
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  expect(figures().map(([key]) => key)).not.toContain("open");
  expect(figures()[0]).toEqual(["new", "2", true]);
  const asked = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
  expect(asked.some((path) => path.includes("open_leads"))).toBe(false);
});

// Offline, every screen has one line of its own (shell/offline-watch.tsx).
// Home adds no second one, keeps the numbers it had, and reads again once back.
it("keeps what it had offline without a line of its own, and reads again when back", async () => {
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/team": team({ new: 4 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    ...counts("all", 4, 7, 2),
  });
  const corner = document.createElement("div");
  document.body.append(corner);
  const cornerRoot = createRoot(corner);
  await act(async () => cornerRoot.render(<NoticeCenter />));
  await mount(true);
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  let online = false;
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  try {
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(document.body.textContent).not.toContain("offline");
    expect(figures()[0]).toEqual(["new", "4", true]);
    const asked = vi.mocked(fetch).mock.calls.length;
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await act(async () => Promise.resolve());
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(asked);
  } finally {
    delete (navigator as { onLine?: boolean }).onLine;
    await act(async () => cornerRoot.unmount());
    corner.remove();
  }
});

// One hero card (owner, live bench, 11 Dec 2026): the ring, and Leads, Calls
// and Picked up stacked beside it; the sellers live in the deck below.
it("shows the side's leads and calls beside the ring", async () => {
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/team": team({ new: 4 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    ...counts("all", 4, 7, 2),
  });
  await mount(true);
  const rows = [...host.querySelectorAll("[data-row]")].map((row) =>
    row.getAttribute("data-row"),
  );
  expect(rows).toEqual(["leads", "calls"]);
  expect(host.textContent).not.toContain("Team performance");
});

it("opens an owner's Home on Team, whatever was chosen on an earlier visit", async () => {
  window.localStorage.setItem("sx:home-view:p-owner", "mine");
  window.localStorage.setItem("sx:home-view:person-1", "mine");
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/team": team({ new: 4 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    ...counts("all", 4, 7, 2),
  });
  await mount(true);
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  // The Team | Me view, not Home's pull-to-refresh mark, which says its own
  // mode too ("idle") and comes first since pull to refresh (62edc21f0).
  expect(
    host
      .querySelector('[data-mode]:not([aria-hidden="true"])')
      ?.getAttribute("data-mode"),
  ).toBe("team");
  expect(window.location.search).not.toContain("view=mine");
});

// The owner (10 Nov 2026): "Refresh isn't well done". Home pulls to refresh as
// Leads does; its mark waits, unseen, at the top.
it("can be pulled down to read everything again", async () => {
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/team": team({ new: 4 }),
    "/v1/lead-desk/performance/sellers*": effort(true),
    ...counts("all", 4, 7, 2),
  });
  await mount(true);
  const mark = host.querySelector('[data-home] > [aria-hidden="true"]');
  expect(mark?.getAttribute("data-mode")).toBe("idle");
  expect(mark?.querySelectorAll("i")).toHaveLength(5);
});

it("keeps every figure calm when nothing waits", async () => {
  answer({
    "/v1/lead-desk": owner(desk([])),
    "/v1/lead-desk/reports/performance*": performance({
      sellers: [],
      pipeline: { new: 0, not_connected: 1 },
    }),
    "/v1/lead-desk/team": team({ not_connected: 1, won: 9 }),
    "/v1/lead-desk/performance/sellers*": effort(false),
    ...counts("all", 0, 1, 0),
  });
  await mount(true);
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  expect(figures().filter(([, , red]) => red)).toEqual([]);
  expect(host.querySelector("[data-need]")).toBeNull();
  // One lead is still open: nothing waits, and it is not "all clear".
  expect(host.textContent).toContain("Nothing waiting");
  expect(host.textContent).not.toContain("All clear");
});

it("switches an owner between Team and Me in one tap", async () => {
  answer({
    "/v1/lead-desk": owner(desk([row("ravi sample", { overdue: true })])),
    "/v1/lead-desk/reports/performance*": performance(),
  });
  await mount(true);
  const mine = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Me",
  )!;
  await act(async () => mine.click());
  await act(async () => Promise.resolve());
  expect(window.location.search).toBe("?view=mine");
  // The owner's own day is the seller's Home: Dipak's blocks (handoff, 31 Oct).
  expect(host.textContent).toContain("Next action");
  // Its tasks have no answer here: the tile stands, with a dash.
  expect(host.querySelector("[data-card=tasks]")?.textContent).toContain("–");
  const back = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Team",
  )!;
  await act(async () => back.click());
  await act(async () => Promise.resolve());
  expect(window.location.search).toBe("");
  expect(host.querySelector("a[data-figure=unowned]")).not.toBeNull();
});

it("shows separate visit counts for Team and Me, including cached returns", async () => {
  const visits = (count: number) => ({
    period: "this_month",
    new_leads: count,
    visits_done: count + 1,
    bookings: count + 2,
  });
  answer({
    "/v1/lead-desk": owner(desk([row("Fictional buyer")])),
    "/v1/lead-desk/reports/performance*": performance(),
    "/v1/lead-desk/reports/visits?period=this_month&scope=team": visits(10),
    "/v1/lead-desk/reports/visits?period=this_month&scope=mine": visits(1),
    "/v1/lead-desk/reports/visits?period=7&scope=mine": {
      ...visits(4),
      period: "7",
    },
    "/v1/lead-desk/reports/visits?period=7&scope=team": {
      ...visits(20),
      period: "7",
    },
  });
  await mount(true);
  const numbers = () =>
    [...host.querySelectorAll('[aria-label="Visits and bookings"] dd')].map(
      (cell) => cell.textContent,
    );
  const choose = async (label: string) => {
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === label)!
        .click(),
    );
  };
  expect(numbers()).toEqual(["10", "11", "12"]);
  await choose("Me");
  expect(window.location.search).toBe("?view=mine");
  expect(numbers()).toEqual(["1", "2", "3"]);
  await choose("Team");
  expect(numbers()).toEqual(["10", "11", "12"]);
  await choose("Me");
  expect(numbers()).toEqual(["1", "2", "3"]);
  const period = host.querySelector<HTMLSelectElement>(
    '[aria-label="Visit reporting period"]',
  )!;
  await act(async () => {
    period.value = "7";
    period.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(numbers()).toEqual(["4", "5", "6"]);
  await choose("Team");
  expect(numbers()).toEqual(["20", "21", "22"]);
  const requests = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
  for (const scope of ["team", "mine"]) {
    expect(requests).toContain(
      `/v1/lead-desk/reports/visits?period=this_month&scope=${scope}`,
    );
    expect(requests).toContain(
      `/v1/lead-desk/reports/visits?period=7&scope=${scope}`,
    );
  }
});

// Owner, #20 (26 Oct 2026): a brand-new workspace starts with three steps.
const empty = () => ({
  ...desk([]),
  numbers: {
    calls: 0,
    connected: 0,
    talk_seconds: 0,
    follow_ups_done: 0,
    new_assigned: 0,
  },
  counts: {
    open: 0,
    new: 0,
    follow_up_due: 0,
    not_connected: 0,
    later_today: 0,
    unassigned: null,
  },
});
const team = (byStage: Record<string, number>) => ({
  reps: [],
  settings: {
    revision: 1,
    auto_reassign: false,
    reassign_minutes: 10,
    default_country: "91",
  },
  by_stage: byStage,
  by_source: {},
  unassigned: 0,
  waiting_first_call: 0,
});

it("says when its content is drawn, so the sandbox card can follow it", async () => {
  // The QA robot, 9 Nov 2026 (474deee5): the sandbox card under Home was
  // drawn while this block was still empty, and pushed down when it filled.
  const drawn = vi.fn();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      if (String(input) !== "/v1/lead-desk")
        return new Response("{}", { status: 404 });
      await held;
      return new Response(JSON.stringify(desk([])));
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(<SalesHome manager={false} onDrawn={drawn} />),
  );
  expect(drawn).not.toHaveBeenCalled();
  await act(async () => release());
  await vi.waitFor(() => expect(drawn).toHaveBeenCalled());
});

it("starts a new seller with three steps, no empty figures", async () => {
  answer({ "/v1/lead-desk": empty() });
  await mount(false);
  expect(host.textContent).toContain("Welcome to Sales XRay. Start here.");
  expect(host.textContent).toContain("Analyse a call");
  expect(host.textContent).not.toContain("All caught up");
});

it("starts a new organisation's owner with Add your team", async () => {
  answer({ "/v1/lead-desk": owner(empty()), "/v1/lead-desk/team": team({}) });
  await mount(true);
  await act(async () => Promise.resolve());
  expect(host.textContent).toContain("Add your team");
});

// 22 Dec 2026: counted only once the desk had answered, a new company saw the
// team's page first and its first steps a moment later.
it("counts the team's leads beside the desk, so a new company opens on its first steps", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const path = String(input);
      asked.push(path);
      if (path === "/v1/lead-desk/team")
        return new Response(JSON.stringify(team({})));
      if (path.startsWith("/v1/lead-desk/performance/sellers"))
        return new Response(JSON.stringify(effort(false)));
      if (path !== "/v1/lead-desk") return new Response("{}", { status: 404 });
      await held;
      return new Response(JSON.stringify(owner(empty())));
    }),
  );
  await mount(true);
  expect(asked).toContain("/v1/lead-desk/team");
  // The day has answered and has no calls: the page keeps its outline, for a
  // new company's page is another one.
  expect(
    asked.some((path) => path.startsWith("/v1/lead-desk/performance/sellers")),
  ).toBe(true);
  expect(host.textContent).not.toContain("No calls yet");
  await act(async () => release());
  await vi.waitFor(() => expect(host.textContent).toContain("Add your team"));
  expect(asked.filter((path) => path === "/v1/lead-desk/team")).toHaveLength(1);
});

it("keeps the team's Home for an owner whose sellers have leads", async () => {
  answer({
    "/v1/lead-desk": owner(empty()),
    "/v1/lead-desk/team": team({ new: 5 }),
  });
  await mount(true);
  await act(async () => Promise.resolve());
  expect(host.textContent).not.toContain("Welcome to Sales XRay");
});

// Roles B (27 Oct 2026): a Viewer reads the team's Home and changes nothing.
it("gives a Viewer the team's Home with nothing to change", async () => {
  answer({
    "/v1/lead-desk": {
      ...empty(),
      me: { ...desk([]).me, role: "viewer", can_manage: false },
      counts: { ...empty().counts, unassigned: 2 },
    },
    "/v1/lead-desk/team": team({}),
    "/v1/lead-desk/reports/performance*": {
      days: 7,
      start: "2026-10-16",
      end: "2026-10-22",
      current: outcomes(2),
      previous: outcomes(1),
      sellers: [],
      pipeline: {},
    },
  });
  await mount(true);
  await act(async () => Promise.resolve());
  // No first steps in an empty workspace, and no My day: a Viewer works no leads.
  expect(host.textContent).not.toContain("Welcome to Sales XRay");
  expect(host.textContent).not.toContain("Let's get you calling");
  expect(
    Array.from(host.querySelectorAll("button")).some(
      (button) => button.textContent === "My day",
    ),
  ).toBe(false);
  expect(host.textContent).toContain("Needs you now");
  // The team's floor, read only: no settings, no My work.
  expect(host.querySelector("a[data-figure=unowned]")).not.toBeNull();
  expect(host.querySelector('a[href="/settings/lead-rules"]')).toBeNull();
  expect(host.textContent).not.toContain("late follow-up");
  expect(host.textContent).not.toContain("Analyse yourself");
  expect(
    Array.from(host.querySelectorAll("button")).some(
      (button) => button.textContent === "Controls",
    ),
  ).toBe(false);
});

it.each([false, true])(
  "keeps the personal Home sections before Work queue (manager=%s)",
  async (manager) => {
    const personal = desk([row("Fictional buyer")]);
    const own = {
      counts: { new: 1, open_leads: 3, follow_ups_today: 0 },
      numbers: personal.numbers,
      numbers_week: personal.numbers,
      numbers_month: personal.numbers,
      to_call_today: { left: 1, called: 2 },
      next_lead: personal.queue[0],
      upcoming: [],
      new_key: "new",
      open_key: "open_leads",
    };
    answer({
      "/v1/lead-desk": {
        ...(manager ? owner(personal) : personal),
        sides: { inbound: own, cold: own },
      },
      "/v1/lead-desk/sides?scope=mine": { inbound: true, cold: false },
      "/v1/lead-desk/tasks?view=today": { tasks: [], counts: {} },
      "/v1/lead-desk/tasks?view=overdue": { tasks: [], counts: {} },
      "/v1/lead-desk/work-queue": {
        fresh: [],
        stale: [],
        hot: [],
        due: [],
        overdue: [],
        upcoming: [],
        visits: [],
        counts: {
          fresh: 0,
          stale: 0,
          hot: 0,
          due: 0,
          overdue: 0,
          upcoming: 0,
          visits: 0,
        },
        generated_at: "2026-12-04T06:00:00Z",
      },
    });
    await mount(manager);
    if (manager) {
      // Team does not gain a personal queue; Me keeps the same order as a seller.
      expect(host.textContent).not.toContain("Work queue");
      await act(async () =>
        [...host.querySelectorAll("button")]
          .find((b) => b.textContent === "Me")!
          .click(),
      );
    }
    const headings = [...host.querySelectorAll("h2,h3")].map(
      (h) => h.textContent,
    );
    const queueIndex = headings.indexOf("Work queue");
    for (const title of ["Today's overview", "Next action", "Done today"]) {
      expect(headings.indexOf(title)).toBeGreaterThanOrEqual(0);
      expect(headings.indexOf(title)).toBeLessThan(queueIndex);
    }
    expect(
      host.querySelector('[role="tablist"][aria-label="Work queue"]'),
    ).not.toBeNull();
    expect(host.querySelector("#queue-tab-visits")).toBeNull();
    expect(host.querySelector("#queue-tab-hot")).toBeNull();
  },
);

it("keeps Visits and bookings off a phone-width Home", async () => {
  answer({
    "/v1/lead-desk": owner(desk([row("Fictional buyer")])),
    "/v1/lead-desk/reports/performance*": performance(),
  });
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
  try {
    await mount(true);
    expect(host.querySelector('[aria-label="Visits and bookings"]')).toBeNull();
    const requests = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(requests.some((url) => url.includes("/reports/visits"))).toBe(false);
  } finally {
    window.matchMedia = original;
  }
});

// 25 Dec 2026: a phone had four places about the team (who needs help, who has
// not started, Your team, Results); now one plate holds them as rows.
it("keeps a phone's rows about the team on one plate", async () => {
  answer({
    "/v1/lead-desk": owner(desk([row("Fictional buyer")])),
    "/v1/lead-desk/performance/sellers*": effort(false),
    "/v1/lead-desk/reports/performance*": performance(),
  });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await mount(true);
  await act(async () => Promise.resolve());
  const team = host.querySelector('[aria-labelledby="sellers-title"]')!;
  expect(team.querySelector("h2")?.textContent).toBe("Team");
  const plate = team.querySelector("ul")!;
  expect(
    [...plate.children].map((item) => item.querySelector("a, button")),
  ).not.toContain(null);
  const names = [...plate.children].map((item) => item.textContent ?? "");
  expect(names).toHaveLength(4);
  expect(names[1]).toMatch(/not started/i);
  expect(names[2]).toContain("Your team");
  expect(names[3]).toContain("Results");
  expect(host.querySelectorAll('a[href="/reports"]')).toHaveLength(1);
  expect(host.querySelectorAll('a[href="/settings/team"]')).toHaveLength(1);
});

// 23 Dec 2026: after a new start of the app Home was an outline until the desk
// had answered, and its counts, money and tasks only a round after that.
it.each([true, false])(
  "draws Home as it was when the app starts again, and asks everything together (manager: %s)",
  async (manager) => {
    type Kept = Awaited<ReturnType<KeptStore["all"]>>[number];
    const disk = new Map<string, Kept>();
    const start = () => {
      resetHomeReads();
      setKeptStoreForTests({
        all: async () => [...disk.values()],
        put: async (entry) => {
          disk.set(`${entry.owner} ${entry.name}`, entry);
        },
        drop: async (entries) => {
          for (const { owner: who, name } of entries)
            disk.delete(`${who} ${name}`);
        },
        clear: async () => disk.clear(),
      });
    };
    const show = async () => {
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      await act(async () =>
        root.render(
          <WorkspaceAccessContext.Provider
            value={{
              status: "ready",
              authenticated: true,
              context: { personId: "p", sessionId: "s", tenantId: "demo" },
              retry: () => undefined,
            }}
          >
            <SalesHome manager={manager} />
          </WorkspaceAccessContext.Provider>,
        ),
      );
      for (let turn = 0; turn < 5; turn += 1)
        await act(async () => Promise.resolve());
    };
    const own = {
      counts: { new: 3, open_leads: 7, follow_ups_today: 1 },
      numbers: desk([]).numbers,
      numbers_week: desk([]).numbers,
      numbers_month: desk([]).numbers,
      to_call_today: { left: 4, called: 2 },
      next_lead: row("umesh sample"),
      upcoming: [],
      new_key: "new",
      open_key: "open_leads",
    };
    const mine = { ...desk([]), sides: { inbound: own, cold: own } };
    const target = { won: 200_000, target: 500_000, month_gone: 0.5 };
    window.localStorage.setItem("sx:home-sides", "10");
    start();
    answer({
      ...stages({ interested: 6, follow_up: 9 }, { follow_up: 9 }),
      "/v1/lead-desk": manager ? owner(mine) : mine,
      "/v1/lead-desk/team": team({ new: 4 }),
      "/v1/lead-desk/sides?scope=mine": { inbound: { leads: 3 } },
      "/v1/lead-desk/performance/sellers*": effort(true),
      "/v1/lead-desk/tasks?view=today": {
        tasks: [
          {
            task_id: "t1",
            revision: 1,
            kind: "task",
            status: "open",
            title: "Send the floor plan",
            starts_at: new Date().toISOString(),
            lead_id: null,
            lead_name: null,
          },
        ],
        counts: {},
      },
      "/v1/lead-desk/revenue?scope=*": {
        month: indiaToday().slice(0, 7),
        needs: null,
        amount_not_set: 0,
        sellers: [],
        ...target,
      },
      "/v1/lead-desk/reports/visits*": {
        period: "this_month",
        new_leads: 5,
        visits_done: 3,
        bookings: 1,
      },
      "/v1/lead-desk/revenue/targets": {
        revision: 1,
        can_manage: true,
        typical_deal: 200_000,
        targets: [],
      },
      "/v1/lead-desk/work-queue": {
        fresh: [row("meera sample")],
        stale: [],
        hot: [],
        overdue: [],
        due: [],
        upcoming: [],
        visits: [],
        counts: { priority: 1, fresh: 1 },
        generated_at: new Date().toISOString(),
      },
      ...counts("all", 4, 18, 2, 9),
    });
    // The month's percent counts up each time its bar is drawn, and the queue's
    // button says that it is being read.
    const words = () =>
      host.textContent
        ?.replace(/(of ₹5 L · [A-Z][a-z]+)\d+%/, "$1")
        .replace("Refreshing…", "Refresh");
    await show();
    const before = words();
    expect(before).toContain("Send the floor plan");
    expect(before).toContain("of ₹5 L");
    if (manager)
      expect(figures().slice(0, 4)).toEqual([
        ["new", "4", true],
        ["open", "18", false],
        ["late", "9", true],
        ["unowned", "2", true],
      ]);
    else
      for (const name of ["Umesh Sample", "Meera Sample"])
        expect(before).toContain(name);
    await act(async () => root.unmount());
    host.remove();

    start();
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((input) => {
        asked.push(String(input));
        return new Promise(() => undefined);
      }),
    );
    await show();
    expect(words()).toBe(before);
    expect(asked).toEqual(
      expect.arrayContaining([
        "/v1/lead-desk",
        "/v1/lead-desk/tasks?view=today",
        ...(manager ? Object.keys(counts("all", 0, 0, 0)) : []),
      ]),
    );
    setKeptStoreForTests(null);
  },
);
