import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_FILTERS } from "./leakage-client";
import type { LeakageReport } from "./leakage-types";

vi.mock("next/navigation", () => ({
  usePathname: () => "/reports/leakage",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const { PersonPage, personTitle } = await import("./leakage-person");

const report = {
  now: "2026-03-31T12:00:00Z",
  period: {
    key: "quarter",
    start: "2026-01-01",
    end: "2026-03-31",
    finished: "2026-03-31",
    monthly: true,
    days: 90,
  },
  filters: {
    people: [
      { person_id: "p1", name: "Meera Sample", photo_url: null },
      { person_id: "p2", name: "Ravi Sample", photo_url: null },
    ],
  },
  reasons: [{ key: "routine_incomplete", target: 6 }],
  people: [
    {
      person_id: "p1",
      had: 120,
      leads: 64,
      amount: 90000,
      reasons: [
        { key: "late_first_call", leads: 40, amount: 60000, figure: 330 },
        { key: "routine_incomplete", leads: 12, amount: null, figure: 3 },
        { key: "never_called", leads: 1, amount: 30000, figure: null },
        { key: "no_next_step", leads: 5, amount: null, figure: null },
        { key: "skill_17", leads: 4, amount: null, figure: 2 },
        { key: "gone_quiet", leads: 2, amount: null, figure: 18 },
      ],
    },
    { person_id: "p2", had: 30, leads: 0, amount: null, reasons: [] },
  ],
  basis: {
    hours: { set: true, days: [], start: "10:00", end: "19:00", days_off: 0 },
  },
} as unknown as LeakageReport;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const draw = (node: React.ReactNode) => act(async () => root.render(node));
const text = () => (host.textContent ?? "").replaceAll("\u00a0", " ");

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const show = (person: string) =>
  draw(<PersonPage person={person} report={report} filters={NO_FILTERS} />);

describe("one salesperson", () => {
  it("has up to five plain sentences, each with its leads and its page", async () => {
    await show("p1");
    const rows = [...host.querySelectorAll("li a")];
    expect(rows).toHaveLength(5);
    const said = rows.map((row) => row.textContent!.replaceAll("\u00a0", " "));
    expect(said[0]).toContain(
      "First call usually comes 5 h 30 m after the lead.",
    );
    expect(said[0]).toContain("40 leads");
    expect(said[0]).toContain("₹60,000");
    expect(said[1]).toContain(
      "Gives up after 3 tries, usually. The plan is 6.",
    );
    expect(rows[0]!.getAttribute("href")).toBe(
      "/reports/leakage?person=p1&reason=late_first_call",
    );
  });

  it("never writes a missing amount as ₹0", async () => {
    await show("p1");
    expect(text()).not.toContain("₹0");
    expect(text()).toContain("64 of the 120 leads they had");
  });

  it("is fair to somebody with nothing to fix", async () => {
    await show("p2");
    expect(text()).toContain("Nothing here to fix.");
    expect(personTitle("p2", report)).toBe("Ravi Sample");
    expect(personTitle("gone", null)).toBe("Salesperson");
  });
});

describe("a report without its dates", () => {
  it("shows the person and leaves the line of dates out", async () => {
    await show("p1");
    expect(host.textContent).toContain("Leads that came 1 Jan to 31 Mar");
    await draw(
      <PersonPage
        person="p1"
        report={{ ...report, period: { ...report.period, start: "", end: "" } }}
        filters={NO_FILTERS}
      />,
    );
    expect(host.textContent).toContain("Meera Sample");
    expect(host.textContent).not.toContain("Leads that came");
  });
});
