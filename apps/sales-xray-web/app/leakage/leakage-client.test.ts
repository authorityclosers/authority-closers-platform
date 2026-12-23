// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";

import { STEP_KEY } from "../shell/step-back";
import {
  agoWords,
  figureText,
  filtersFrom,
  fullMoney,
  inOrder,
  leakageHref,
  leakageQuery,
  money,
  NO_FILTERS,
  parseLeakage,
  parseLeakageLeads,
  putFilters,
  salesWords,
} from "./leakage-client";
import { counting, withAmounts } from "./leakage-page-fixture";

beforeEach(() => window.history.replaceState(null, "", "/reports/leakage"));

it("keeps every number of the server's answer as it is", () => {
  const report = parseLeakage(withAmounts);
  expect(report.headline).toMatchObject({
    state: "money",
    amount: 640000,
    now_amount: 1200000,
    possible_amount: 1840000,
    more_sales: 21,
    need_now: 57,
  });
  expect(report.reasons.map(({ key, amount }) => [key, amount])).toEqual(
    withAmounts.reasons.map(({ key, amount }) => [key, amount]),
  );
  expect(report.basis.hours.days).toEqual([0, 1, 2, 3, 4, 5]);
});

it("leaves an amount that was not sent empty, never 0", () => {
  const report = parseLeakage(counting);
  expect(report.headline.amount).toBeNull();
  expect(report.reasons.every((item) => item.amount === null)).toBe(true);
  expect(report.recovery?.amount).toBeNull();
  // A state and its amount that disagree are never drawn as an amount.
  const odd = parseLeakage({
    ...withAmounts,
    headline: { ...withAmounts.headline, amount: null },
    reasons: [
      { ...withAmounts.reasons[0], amount: null },
      { ...withAmounts.reasons[1], state: "no_gap" },
    ],
  });
  expect(odd.headline.state).toBe("counting");
  expect(odd.reasons.map((item) => item.amount)).toEqual([null, null]);
  expect(odd.reasons.map((item) => item.state)).not.toContain("shown");
});

it("draws what it knows and leaves out what it does not", () => {
  const report = parseLeakage({
    headline: { state: "money", amount: 5 },
    reasons: [
      { key: "a_reason_of_tomorrow", category: "process", leads: 4 },
      { key: "never_called", category: "process", leads: "many" },
      null,
      "text",
    ],
    act_now: [{ key: "something_new", leads: 3 }],
    objections: {},
    people: [{ leads: 3 }],
  });
  expect(report.reasons.map((item) => [item.key, item.leads])).toEqual([
    ["never_called", 0],
  ]);
  expect(report.act_now).toEqual([]);
  expect(report.people).toEqual([]);
  expect(report.categories.map((item) => item.key)).toEqual([
    "process",
    "skill",
    "business",
  ]);
  expect(report.recovery).toBeNull();
  for (const nothing of [null, undefined, "", 4, [], {}])
    expect(parseLeakage(nothing).headline.state).toBe("counting");
});

it("reads the leads behind a number, and only real ones", () => {
  const { leads, total, next } = parseLeakageLeads({
    key: "never_called",
    total: 41,
    next: 2,
    leads: [
      { lead_id: "l-1", name: "Asha", result: "paid", amount: 30000 },
      { name: "no id" },
      { lead_id: "l-2", result: "a new one" },
    ],
  });
  expect([total, next]).toEqual([41, 2]);
  expect(leads.map((lead) => [lead.lead_id, lead.result, lead.amount])).toEqual(
    [
      ["l-1", "paid", 30000],
      ["l-2", "open", null],
    ],
  );
});

it("keeps the filters in the address, and only the ones chosen", () => {
  expect(filtersFrom(new URLSearchParams(""))).toEqual(NO_FILTERS);
  const filters = filtersFrom(
    new URLSearchParams(
      "period=custom&start=2026-09-01&end=2026-09-30&person=p-1&course=A",
    ),
  );
  expect(filters).toEqual({
    period: "custom",
    start: "2026-09-01",
    end: "2026-09-30",
    person: "p-1",
    course: "A",
    source: null,
  });
  expect(filtersFrom(new URLSearchParams(leakageQuery(filters)))).toEqual(
    filters,
  );
  // Dates that cannot be are not asked for.
  expect(
    filtersFrom(
      new URLSearchParams("period=custom&start=2026-09-30&end=2026-09-01"),
    ),
  ).toEqual(NO_FILTERS);
  expect(leakageHref()).toBe("/reports/leakage");
  expect(leakageHref({ reason: "never_called" }, filters)).toBe(
    "/reports/leakage?period=custom&start=2026-09-01&end=2026-09-30&person=p-1&course=A&reason=never_called",
  );
  expect(leakageHref({ reason: "gone_quiet", now: true })).toBe(
    "/reports/leakage?reason=gone_quiet&now=1",
  );
  expect(leakageHref({ person: "p-2" })).toBe(
    "/reports/leakage?person=p-2&seller=1",
  );
});

it("changes a filter on the page's own entry, so Back leaves in one step", () => {
  window.history.replaceState(
    { [STEP_KEY]: 4 },
    "",
    "/reports/leakage?person=p-1&ui=calm",
  );
  const steps = window.history.length;
  putFilters({ ...NO_FILTERS, period: "month" });
  expect(window.location.search).toBe("?period=month&ui=calm");
  expect(window.history.length).toBe(steps);
  expect(window.history.state).toEqual({ [STEP_KEY]: 4 });
});

it("puts the reasons with an amount first, in the server's order", () => {
  const { reasons } = parseLeakage(withAmounts);
  const mixed = [reasons[6]!, reasons[1]!, reasons[7]!, reasons[0]!];
  expect(inOrder(mixed).map((item) => item.key)).toEqual([
    "payment_options",
    "never_called",
    "no_next_step",
    "timing",
  ]);
});

it("says figures as people do", () => {
  expect(money(1117140)).toBe("₹11.2 L");
  expect(fullMoney(1117140)).toBe("₹11,17,140");
  expect(salesWords(35)).toBe("35 more sales");
  expect(salesWords(1.13)).toBe("1.1 more sales");
  expect(salesWords(1)).toBe("1 more sale");
  // The parts of a wait stay on one line: their spaces do not break.
  expect(
    figureText({ figure: 409, figure_kind: "minutes" }, 540)!.replace(
      /\u00a0/gu,
      " ",
    ),
  ).toBe("6 h 49 m");
  expect(figureText({ figure: 1, figure_kind: "calls" })).toBe("1 call");
  expect(figureText({ figure: 22.4, figure_kind: "days" })).toBe("22 days");
  expect(figureText({ figure: 2.5, figure_kind: "score" })).toBe("2.5 of 5");
  expect(figureText({ figure: null, figure_kind: "days" })).toBeNull();
  const now = "2026-12-22T09:30:00Z";
  expect(agoWords("2026-12-22T08:30:00Z", now)).toBe("1 h");
  expect(agoWords("2026-12-12T09:30:00Z", now)).toBe("10 days");
  expect(agoWords("2026-06-22T09:30:00Z", now)).toBe("6 months");
  expect(agoWords("2027-01-01T00:00:00Z", now)).toBeNull();
  expect(agoWords(null, now)).toBeNull();
});

it("leaves out a date that is missing or isn't one", () => {
  const report = parseLeakage({
    ...withAmounts,
    now: "soon",
    period: { ...withAmounts.period, start: null, end: "2026-99-99" },
    act_now: [{ ...withAmounts.act_now[0], oldest_at: "long ago" }],
    basis: { ...withAmounts.basis, start: undefined, end: undefined },
  });
  expect(Number.isNaN(Date.parse(report.now))).toBe(false);
  expect([report.period.start, report.period.end]).toEqual(["", ""]);
  expect([report.basis.start, report.basis.end]).toEqual(["", ""]);
  expect(report.act_now[0]!.oldest_at).toBeNull();
  const { leads } = parseLeakageLeads({
    leads: [{ lead_id: "l1", at: "?", result_at: "", counts_from: "x" }],
  });
  expect(leads[0]).toMatchObject({
    arrived_at: "",
    at: null,
    result_at: null,
    counts_from: null,
  });
});

it("takes only days the calendar has from an address", () => {
  const period = (start: string, end: string) =>
    filtersFrom(new URLSearchParams(`period=custom&start=${start}&end=${end}`))
      .period;
  expect(period("2026-09-01", "2026-09-30")).toBe("custom");
  expect(period("2026-02-28", "2026-02-31")).toBe("quarter");
  expect(period("2026-99-99", "2026-99-99")).toBe("quarter");
});
