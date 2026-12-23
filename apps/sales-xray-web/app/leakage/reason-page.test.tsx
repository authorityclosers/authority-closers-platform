import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STEP_KEY } from "../shell/step-back";
import { NO_FILTERS, type LeakageLeadsRead } from "./leakage-client";
import type {
  LeakageLead,
  LeakageReason,
  LeakageReport,
} from "./leakage-types";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const handOver = vi.hoisted(() => vi.fn());
const asked = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/reports/leakage",
}));
vi.mock("../leads/lead-handoff", () => ({ handOverLead: handOver }));
vi.mock("./leakage-client", async (original) => ({
  ...(await original<typeof import("./leakage-client")>()),
  useLeakageLeads: (...of: unknown[]) => {
    asked(...of);
    return read.value;
  },
}));

const { ReasonPage, ReasonSkeleton } = await import("./reason-page");

const lead = (own: Partial<LeakageLead> = {}): LeakageLead => ({
  lead_id: "l1",
  name: "Asha Example",
  course: "Course A",
  source: "website",
  arrived_at: "2026-02-02T09:00:00Z",
  counts_from: null,
  person_id: "p1",
  at: "2026-02-03T11:19:00Z",
  figure: 409,
  counted: true,
  result: "not_paid",
  result_at: "2026-02-20T06:00:00Z",
  lost_reason: "not_now",
  amount: null,
  submission_id: null,
  quote: null,
  start_ms: null,
  end_ms: null,
  ...own,
});
const leads = (own: Partial<LeakageLeadsRead> = {}): LeakageLeadsRead => ({
  leads: [lead(), lead({ lead_id: "l2", name: "Bela Example" })],
  total: 250,
  people: [],
  more: false,
  loadMore: vi.fn(),
  failed: false,
  busy: false,
  again: vi.fn(),
  ...own,
});

const late: LeakageReason = {
  key: "late_first_call",
  category: "process",
  state: "shown",
  amount: 80000,
  more_sales: 4,
  leads: 250,
  counted: 240,
  per_month: 80,
  open: 0,
  affected: { leads: 240, paid: 12, rate: 5, open: 0 },
  compared: { leads: 400, paid: 40, rate: 10, open: 0 },
  gap: 5,
  value: 20000,
  checks: [{ key: "affected", ok: true, have: 240, need: 30 }],
  figure: 420,
  figure_kind: "minutes",
  target: 15,
  bands: [
    { key: "in_time", leads: 400, paid: 40 },
    { key: "later", leads: 240, paid: 12 },
  ],
  people: [
    { person_id: "p1", leads: 90, amount: 30000, figure: 330 },
    { person_id: null, leads: 7, amount: null, figure: null },
  ],
};
const report = (own: Partial<LeakageReport> = {}): LeakageReport =>
  ({
    now: "2026-03-31T12:00:00Z",
    can_manage: true,
    period: {
      key: "quarter",
      start: "2026-01-01",
      end: "2026-03-31",
      finished: "2026-03-31",
      monthly: true,
      days: 90,
    },
    filters: {
      people: [{ person_id: "p1", name: "Meera Sample", photo_url: null }],
      courses: [],
      sources: [],
      person_id: null,
      course: null,
      source: null,
    },
    reasons: [late],
    act_now: [
      {
        key: "never_called",
        leads: 41,
        from_file: 6,
        oldest_at: "2026-03-01T06:00:00Z",
      },
    ],
    objections: [],
    people: [],
    basis: {
      start: "2026-01-01",
      end: "2026-03-31",
      outcome_days: 30,
      hours: { set: true, days: [], start: "10:00", end: "19:00", days_off: 0 },
      value: 20000,
      value_from: "own",
      value_deals: 90,
    },
    ...own,
  }) as unknown as LeakageReport;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const draw = (node: React.ReactNode) => act(async () => root.render(node));
/** The first button or link whose name has these words. */
const control = (words: string) =>
  [...host.querySelectorAll<HTMLElement>("button, a")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent ?? "")
      .replaceAll("\u00a0", " ")
      .includes(words),
  )!;
const tap = (item: HTMLElement) => act(async () => item.click());
const headings = () =>
  [...host.querySelectorAll("h1, h2")].map((item) => item.textContent);
const text = () => (host.textContent ?? "").replaceAll("\u00a0", " ");

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  read.value = leads();
  window.history.replaceState({}, "", "/reports/leakage?reason=x");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

/** The list's own number, as the server gives it for these leads. */
const holds = (total: number) => {
  read.value = leads({ total });
};
const show = (reason: string, own: Partial<LeakageReport> = {}, now = false) =>
  draw(
    <ReasonPage
      reason={reason}
      now={now}
      report={report(own)}
      filters={NO_FILTERS}
    />,
  );

describe("a reason's page", () => {
  it("shows both groups, and a sum whose parts make the amount", async () => {
    await show("late_first_call");
    expect(host.querySelector("h1")?.textContent).toBe("First call came late");
    expect(control("First call came late: 12 of 240 bought")).toBeTruthy();
    expect(control("Called in time: 40 of 400 bought")).toBeTruthy();
    const parts = [
      ...host.querySelectorAll('[data-sx-feature="leakage_reason_calc_part"]'),
    ];
    const figures = parts.map((item) =>
      Number(item.querySelector("strong")!.textContent!.replace(/[₹,]/g, "")),
    );
    expect(figures).toEqual([80, 5, 20000]);
    const made = (figures[0]! * figures[1]! * figures[2]!) / 100;
    expect(made).toBe(80000);
    expect(text()).toContain("=₹80,000more a month");
  });

  it("says a person's figure is a score, as the rest of the page does", async () => {
    await show("skill_17", {
      reasons: [
        {
          ...late,
          key: "skill_17",
          category: "skill",
          figure: 2,
          figure_kind: "score",
          target: null,
          people: [{ person_id: "p1", leads: 9, amount: null, figure: 2 }],
        } as LeakageReason,
      ],
    });
    expect(text()).toContain("9 leads, usually scored 2 of 5");
  });

  it("says where a tapped part comes from", async () => {
    await show("late_first_call");
    const part = control("₹20,000");
    expect(part.getAttribute("aria-expanded")).toBe("false");
    await tap(part);
    expect(part.getAttribute("aria-expanded")).toBe("true");
    expect(text()).toContain("From your own sales, 90 with an amount.");
  });

  it("opens the leads of the group that was tapped", async () => {
    await show("late_first_call");
    expect(asked).toHaveBeenLastCalledWith(
      "late_first_call",
      "affected",
      NO_FILTERS,
    );
    expect(headings()).toContain("250 leads");
    // The list holds a few more than the glass could compare.
    holds(412);
    await tap(control("Called in time: 40 of 400 bought"));
    expect(asked).toHaveBeenLastCalledWith(
      "late_first_call",
      "compared",
      NO_FILTERS,
    );
    expect(headings()).toContain("412 leads");
  });

  it("shows one person's leads, and everyone again", async () => {
    await show("late_first_call");
    holds(90);
    await tap(control("Meera Sample"));
    expect(asked).toHaveBeenLastCalledWith("late_first_call", "affected", {
      ...NO_FILTERS,
      person: "p1",
    });
    expect(headings()).toContain("90 leads");
    holds(250);
    await tap(
      host.querySelector<HTMLElement>(
        '[data-sx-feature="leakage_reason_everyone"]',
      )!,
    );
    expect(headings()).toContain("250 leads");
  });

  it("has no ₹0 and no sum before there is an amount, and says what is missing", async () => {
    await show("late_first_call", {
      reasons: [
        {
          ...late,
          state: "few_leads",
          amount: null,
          gap: null,
          value: null,
          checks: [
            { key: "affected", ok: false, have: 13, need: 30 },
            { key: "gap", ok: null, have: null, need: null },
          ],
        },
      ],
    });
    expect(headings()).not.toContain("Check it yourself");
    expect(headings()).toContain("What ₹ still needs");
    expect(text()).toContain("13 of 30");
    expect(text()).not.toContain("₹0");
  });

  it("gives its place to the report for a reason it has no words for", async () => {
    window.history.replaceState(
      { [STEP_KEY]: 3 },
      "",
      "/reports/leakage?reason=something_new",
    );
    await show("something_new");
    const { pathname, search } = window.location;
    expect(pathname + search).toBe("/reports/leakage");
    // The same step of the app's own Back as before.
    expect(window.history.state[STEP_KEY]).toBe(3);
    expect(text()).toBe("");
  });

  it("says so when no lead had it", async () => {
    await show("missed_promise");
    expect(text()).toContain("No lead had this in the time you picked.");
  });
});

describe("a reason in a report without its dates", () => {
  it("leaves the line of dates out and keeps the rest", async () => {
    const { period, basis } = report({});
    await show("late_first_call");
    expect(text()).toContain("Leads that came");
    await show("late_first_call", {
      period: { ...period, start: "", end: "" },
      basis: { ...basis, start: "", end: "" },
    });
    expect(text()).toContain("₹80,000");
    expect(text()).not.toContain("Leads that came");
    await tap(control("80"));
    expect(text()).not.toMatch(/ from +to |Invalid|NaN/u);
  });
});

describe("the leads that wait now", () => {
  it("says how many, how old, which came from a file, and where to start", async () => {
    await show("never_called", {}, true);
    expect(text()).toContain("41leads wait");
    expect(text()).toContain("The oldest came 1 Mar.");
    expect(text()).toContain("6 of them came from a file.");
    expect(asked).toHaveBeenLastCalledWith("never_called", "now", NO_FILTERS);
    expect(control("Start calling").getAttribute("href")).toBe(
      "/leads?view=to_call&contact=never&side=inbound",
    );
  });
});

describe("quiet leads a call could still win", () => {
  const recovery = {
    state: "shown",
    leads: 50,
    amount: 120000,
    rate: 12.4,
    left_rate: 0.4,
    gap: 12,
    value: 20000,
  } as LeakageReport["recovery"];

  it("have an amount, the sum that makes it, and the leads", async () => {
    await show("recovery", { recovery }, true);
    expect(host.querySelector("h1")?.textContent).toBe("Could still come");
    expect(text()).toContain("₹1.2 Lcould still come");
    expect(text()).toContain(
      "50 leads × 12 more of 100 × ₹20,000 a sale = ₹1,20,000",
    );
    expect((50 * 12 * 20000) / 100).toBe(recovery!.amount);
    expect(asked).toHaveBeenLastCalledWith("recovery", "now", NO_FILTERS);
  });

  it("show no sum whose parts do not make the amount", async () => {
    await show("recovery", { recovery: { ...recovery!, amount: 90000 } }, true);
    expect(text()).not.toContain("a sale =");
  });
});

describe("sales that came after all", () => {
  const won_back: LeakageReport["won_back"] = {
    leads: 29,
    amount: 880000,
    no_amount: 0,
    start: "2026-01-01",
    end: "2026-03-31",
    parts: [],
  };

  it("have their sum, their time and exactly their leads", async () => {
    await show("won_back", { won_back }, true);
    expect(host.querySelector("h1")?.textContent).toBe("Won back");
    expect(text()).toContain("₹8.8 Lfrom 29 leads");
    expect(text()).toContain("Sales made 1 Jan to 31 Mar");
    expect(headings()).toContain("Latest sale first");
    expect(asked).toHaveBeenLastCalledWith("won_back", "now", NO_FILTERS);
  });

  it("count as leads while no sale has an amount", async () => {
    await show("won_back", { won_back: { ...won_back, amount: 0 } }, true);
    expect(text()).toContain("29leads bought after all");
    expect(text()).not.toContain("₹0");
  });
});

it("keeps the page's shape while it is read", async () => {
  await draw(<ReasonSkeleton />);
  expect(host.querySelector('[aria-label="Loading"]')).toBeTruthy();
});
