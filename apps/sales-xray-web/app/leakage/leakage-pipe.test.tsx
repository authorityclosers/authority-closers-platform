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

import { NO_FILTERS, parseLeakage } from "./leakage-client";
import { counting, withAmounts } from "./leakage-page-fixture";
import { flowOf, LeakingPipe, splitReasons } from "./leakage-pipe";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const draw = (report: typeof withAmounts | typeof counting) =>
  act(async () =>
    root.render(
      <LeakingPipe
        reasons={parseLeakage(report).reasons}
        filters={NO_FILTERS}
        label="Where it leaks"
        workDay={540}
      />,
    ),
  );
const lines = (list: Element | null) =>
  [...(list?.querySelectorAll("a") ?? [])].map((row) =>
    [...row.querySelectorAll("strong, small")].map((part) =>
      part.textContent!.replace(/\u00a0/gu, " "),
    ),
  );

it("draws each leak as thick as its share, and the water thinner after it", () => {
  const flows = flowOf([200, 100, 50], 400);
  expect(flows[0]!.leak / flows[1]!.leak).toBeCloseTo(2);
  expect(flows[1]!.leak / flows[2]!.leak).toBeCloseTo(2);
  flows.forEach((flow, index) => {
    expect(flow.after).toBeCloseTo(flow.before - flow.leak);
    if (index) expect(flow.before).toBe(flows[index - 1]!.after);
  });
  // Some always runs on, and the smallest leak can still be seen.
  const many = flowOf([1_000_000, 900_000, 800_000, 700_000, 1], 1);
  expect(many.at(-1)!.after).toBeGreaterThanOrEqual(6.9);
  expect(many.at(-1)!.leak).toBeGreaterThan(2);
  expect(flowOf([], 0)).toEqual([]);
});

it("runs only amounts through the pipe once there are any", () => {
  const priced = splitReasons(parseLeakage(withAmounts).reasons);
  expect(priced.amounts).toBe(true);
  expect(priced.strongest.map((item) => item.amount)).toEqual([
    190000, 150000, 120000, 90000, 60000,
  ]);
  expect(priced.rest.map((item) => item.key)).toEqual([
    "unassigned",
    "no_next_step",
    "timing",
  ]);
  const leads = splitReasons(parseLeakage(counting).reasons);
  expect(leads.amounts).toBe(false);
  expect(leads.strongest).toHaveLength(5);
});

it("says each reason's name, leads and amount, and opens its page", async () => {
  await draw(withAmounts);
  const list = host.querySelector('ol[aria-label="Where it leaks"]');
  expect(lines(list)).toEqual([
    ["Never called", "60 leads", "₹1.9 L"],
    ["No way to pay in parts", "72 leads", "₹1.5 L"],
    ["First call came late", "120 leads · usually after 5 h 30 m", "₹1.2 L"],
    ["Asking for the decision", "80 leads · scored 2 of 5", "₹90,000"],
    ["Promised call missed", "50 leads", "₹60,000"],
  ]);
  expect(list?.querySelector("a")?.getAttribute("href")).toBe(
    "/reports/leakage?reason=never_called",
  );
  // The drawing is a drawing: a screen reader hears the words alone.
  for (const drawing of host.querySelectorAll("svg"))
    expect(drawing.closest('[aria-hidden="true"]')).not.toBeNull();
});

it("counts leads while there is no amount, and never says ₹0", async () => {
  await draw(counting);
  expect(lines(host.querySelector("ol")).slice(0, 3)).toEqual([
    ["Never called", "60", "leads"],
    ["No way to pay in parts", "72", "leads"],
    ["First call came late", "usually after 5 h 30 m", "120", "leads"],
  ]);
  expect(host.textContent).not.toContain("₹");
});

it("opens the rest in place, each with why it has no amount", async () => {
  await draw(withAmounts);
  const all = host.querySelector("button")!;
  expect(all.textContent).toBe("See all 8");
  await act(async () => all.click());
  expect(host.querySelector("button")).toBeNull();
  expect(lines(host.querySelectorAll("ol")[1]!)).toEqual([
    ["Nobody had the lead", "30 leads", "₹30,000"],
    [
      "Nothing planned after the talk",
      "Not a clear difference yet",
      "90",
      "leads",
    ],
    ["Wrong time for them", "Counted, no ₹ on this one", "44", "leads"],
  ]);
});
