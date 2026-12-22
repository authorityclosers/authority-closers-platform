// @vitest-environment happy-dom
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

import { leakageLine } from "./leakage-card";
import { ReportsHub, standouts, type ReportsData } from "./reports-hub";
import { REPORTS_FIXTURE } from "./reports-fixture";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

const width = (px: number) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: px });

beforeEach(() => {
  width(390);
  window.history.replaceState(null, "", "/reports");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (manager: boolean, data: ReportsData) =>
  act(async () => root.render(<ReportsHub manager={manager} data={data} />));

const titles = () =>
  Array.from(host.querySelectorAll("strong"), (item) => item.textContent);

// Owner, 25 Oct 2026: intelligence from real numbers, most urgent first.
// 22 Dec 2026: leads first; a call that needs a look never leads the page.
it("says what stands out, most urgent first, at most three", () => {
  const said = (data: ReportsData) =>
    standouts(data).map((fact) => `${fact.figure} ${fact.words}`);
  expect(said(REPORTS_FIXTURE)).toEqual([
    "12 follow-ups overdue",
    "2 new leads waited past 10 min for a first call",
    "46% of calls connected, up from 38% the week before",
  ]);
  expect(said({ calls: REPORTS_FIXTURE.calls, pipeline: null })).toEqual([
    "3 calls need a look",
  ]);
  // The figure opens the list it counts: a seller's own late leads, or the
  // team's list with the number Home shows.
  expect(standouts(REPORTS_FIXTURE, false)[0]?.href).toBe(
    "/leads?tab=all&due=late",
  );
  expect(standouts(REPORTS_FIXTURE)[0]?.href).toBe(
    "/leads?tab=all&due=late&side=all",
  );
  // No count of that list: no number, never another report's in its place.
  expect(
    standouts({ ...REPORTS_FIXTURE, overdue: null }).map((fact) => fact.key),
  ).toEqual(["late", "connect", "lost"]);
  expect(
    standouts({ ...REPORTS_FIXTURE, calls: null, sla: null }).map(
      (fact) => fact.key,
    ),
  ).toEqual(["overdue", "connect", "lost"]);
  // Lost leads are counted over the 30 days Analytics opens on.
  expect(
    standouts({ calls: null, pipeline: REPORTS_FIXTURE.pipeline })[0]?.words,
  ).toMatch(/^leads? lost in 30 days: /);
  expect(standouts({ calls: null, pipeline: null })).toEqual([]);
});

it("puts every kind of report in one place, by category", async () => {
  await render(true, REPORTS_FIXTURE);
  expect(
    Array.from(host.querySelectorAll("h2"), (item) => item.textContent),
  ).toEqual(["What stands out", "Calls", "Leads", "Team"]);
  expect(titles()).toEqual([
    "Call reports",
    "Coaching",
    "Analytics",
    "How sales are going",
    "First response",
    "Insights",
    "Sellers",
  ]);
  expect(host.textContent).toContain(
    "19 reports · 2 on the way · 3 need a look",
  );
  expect(host.textContent).toContain(
    "6 won · 9 interested · 46% connected in 7 days",
  );
  expect(host.querySelector('a[href="/leads?tab=numbers"]')).not.toBeNull();
});

it("says where the first-call target is set when there is none (persona row 5a28f46e)", async () => {
  const sla = REPORTS_FIXTURE.sla!;
  await render(true, {
    ...REPORTS_FIXTURE,
    sla: { ...sla, settings: { ...sla.settings, on: false } },
  });
  expect(host.textContent).toContain(
    "Set a first-call target in Team controls on Home",
  );
  expect(host.textContent).not.toContain("Leads settings");
});

it("opens how sales are going on Growth, on the same 7 days, and the sellers on Team", async () => {
  await render(true, REPORTS_FIXTURE);
  const link = (words: string) =>
    [...host.querySelectorAll("a")]
      .find((item) => item.textContent?.includes(words))
      ?.getAttribute("href");
  expect(link("How sales are going")).toBe("/growth?period=7");
  expect(link("of calls connected")).toBe("/growth?period=7");
  // And the sellers, on Team: /organisation goes on to Settings' first page.
  expect(link("Sellers")).toBe("/settings/team");
});

it("never says nothing needs you while the overdue count is missing", async () => {
  await render(false, { calls: null, pipeline: null, overdue: null });
  expect(host.textContent).not.toContain("Nothing needs you");
  expect(host.textContent).toContain("Some reports are unavailable");
});

it("keeps the team's reports for owners and admins", async () => {
  await render(false, { calls: REPORTS_FIXTURE.calls, pipeline: null });
  expect(
    Array.from(host.querySelectorAll('[role="tab"]'), (tab) => tab.textContent),
  ).toEqual(["All", "Calls", "Leads"]);
  expect(titles()).not.toContain("How sales are going");
});

it("shows one category from its chip, kept in the address", async () => {
  await render(true, REPORTS_FIXTURE);
  const calls = Array.from(host.querySelectorAll('[role="tab"]')).find(
    (tab) => tab.textContent === "Calls",
  ) as HTMLButtonElement;
  await act(async () => calls.click());
  expect(window.location.search).toBe("?kind=calls");
  expect(titles()).toEqual(["Call reports", "Coaching"]);
  expect(host.textContent).not.toContain("What stands out");
});

it("draws each line's place while its numbers load", async () => {
  await render(true, {});
  expect(host.textContent).toContain("Call reports");
  expect(host.textContent).not.toContain("0 reports");
  expect(host.textContent).not.toContain("Nothing needs you");
});

it("holds two fact rows while What stands out loads (ux-audit, 1 Nov 2026)", async () => {
  await render(true, { ...REPORTS_FIXTURE, calls: undefined });
  const facts = host.querySelectorAll("[data-facts-loading] > span");
  expect(facts).toHaveLength(2);
});

it("shows every kind at once on a computer, whatever the address asks for", async () => {
  width(1440);
  window.history.replaceState(null, "", "/reports?kind=calls");
  await render(true, REPORTS_FIXTURE);
  expect(host.querySelector('[role="tablist"]')).toBeNull();
  expect(titles()).toHaveLength(7);
});

it("gives a row its live figures, and none where there are none", async () => {
  await render(true, REPORTS_FIXTURE);
  const row = (name: string) =>
    Array.from(host.querySelectorAll("li a")).find((link) =>
      link.querySelector("strong")?.textContent?.startsWith(name),
    )?.textContent;
  expect(row("Analytics")).toBe("Analytics41 leads in 30 days · 46% reached");
  expect(row("Coaching")).toBe("Coaching");
  expect(row("Insights")).toBe("Insights");
});

// Owner, 23 Dec 2026: the one number an owner opens Results for stands first.
it("puts Revenue leakage first for those who have it, on every kind but Calls", async () => {
  const draw = () =>
    act(async () =>
      root.render(
        <ReportsHub manager data={REPORTS_FIXTURE} leakage="still" />,
      ),
    );
  await draw();
  expect(titles()[0]).toBe("Revenue leakage");
  const row = host.querySelector('a[href="/reports/leakage"]')!;
  // Above What stands out, its number's room kept while it is read.
  expect(
    row.compareDocumentPosition(host.querySelector("h2")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(row.querySelector('[class*="figures"]')).not.toBeNull();
  const chip = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (item) => item.textContent === label,
    )!;
  await act(async () => chip("Calls").click());
  expect(titles()).not.toContain("Revenue leakage");
  await act(async () => chip("Leads").click());
  expect(titles()[0]).toBe("Revenue leakage");
  // Without the door there is no row at all.
  await act(async () => chip("All").click());
  await render(false, REPORTS_FIXTURE);
  expect(titles()).not.toContain("Revenue leakage");
});

it("says the page's own number, and never a missing amount as zero", () => {
  const period = {
    key: "quarter",
    monthly: true,
  } as Parameters<typeof leakageLine>[0]["period"];
  const line = (headline: object) =>
    leakageLine({
      period,
      headline: {
        state: "money",
        amount: null,
        now_amount: null,
        possible_amount: null,
        percent: null,
        more_sales: null,
        leads: 0,
        need_now: 0,
        ...headline,
      } as Parameters<typeof leakageLine>[0]["headline"],
    });
  expect(line({ amount: 320_000 })).toEqual({
    figure: "₹3.2 L",
    words: "more a month",
  });
  expect(line({ state: "counting", leads: 41, need_now: 12 })).toEqual({
    figure: "12",
    words: "leads need someone now",
  });
  expect(line({ state: "counting", need_now: 1 })?.words).toBe(
    "lead needs someone now",
  );
  expect(line({ state: "money", amount: null })).toBeNull();
  expect(line({ state: "empty" })).toBeNull();
});
