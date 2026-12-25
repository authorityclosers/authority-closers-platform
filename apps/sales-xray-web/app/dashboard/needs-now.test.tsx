// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

import { NeedsNow, type NeedJob } from "./needs-now";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const jobs: NeedJob[] = [
  {
    key: "late",
    count: 1204,
    label: "Overdue follow-ups",
    href: "/leads?tab=all&due=late",
  },
  {
    key: "unowned",
    count: 7,
    label: "Leads with no owner",
    href: "/leads?who=unassigned",
  },
  { key: "gaps", count: 2, label: "Sellers with a 1h+ break", href: "/growth" },
  // A job a newer server names that this page has no look for.
  { key: "fictional", count: 3, label: "Fictional job", href: "/leads" },
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const draw = (props: Partial<Parameters<typeof NeedsNow>[0]> = {}) =>
  act(async () =>
    root.render(
      <NeedsNow
        jobs={jobs}
        open={{ value: "31", href: "/leads?view=all&step=open_leads" }}
        side="inbound"
        settled
        known
        {...props}
      />,
    ),
  );
const needs = () => [...host.querySelectorAll<HTMLElement>("a[data-need]")];

it("puts the worst job on the strip and every other job beside it, each with its own count and list", async () => {
  await draw();
  expect(needs().map((need) => need.dataset.need)).toEqual([
    "late",
    "unowned",
    "gaps",
    "fictional",
  ]);
  expect(
    needs().map((need) => need.querySelector("strong")?.textContent),
  ).toEqual(["1,204", "7", "2", "3"]);
  expect(needs().map((need) => need.getAttribute("href"))).toEqual(
    jobs.map((job) => job.href),
  );
  expect(needs()[0].textContent).toContain("Overdue follow-ups");
  expect(needs()[0].textContent).toContain("Call");
  expect(needs()[3].textContent).toContain("Fictional job");
  expect(host.textContent).not.toContain("Show");
  expect(
    host.querySelector('a[href="/leads?view=all&step=open_leads"]')
      ?.textContent,
  ).toBe("31 in discussion");
});

it("remembers the room its row takes, its margins too, for the next outline", async () => {
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(56);
  const styles = vi.spyOn(window, "getComputedStyle").mockReturnValue({
    marginTop: "-4px",
    marginBottom: "-12px",
  } as CSSStyleDeclaration);
  await draw({ side: "all" });
  await act(
    async () => void (await new Promise((next) => requestAnimationFrame(next))),
  );
  expect(
    document.documentElement.style.getPropertyValue("--home-needs-row"),
  ).toBe("40px");
  height.mockRestore();
  styles.mockRestore();
});

it("holds its place while the counts are read, with nothing to tap and no number claimed", async () => {
  await draw({ settled: false, known: false, jobs: [] });
  expect(host.querySelectorAll("a")).toHaveLength(0);
  expect(host.textContent).not.toMatch(/all clear/i);
  expect(host.textContent).not.toMatch(/\d/);
});

// 22 Dec 2026: "All clear" stood over open leads, and over one side while the
// other had work. It is said only when no lead is open either.
it("says all clear only when both reads answered and no lead is open", async () => {
  await draw({ jobs: [], open: { value: "0", href: "/leads" } });
  expect(host.textContent).toMatch(/all clear/i);
  await draw({ jobs: [] });
  expect(host.textContent).toContain("Nothing waiting");
  expect(host.textContent).not.toMatch(/all clear/i);
  await draw({ jobs: [], known: false });
  expect(host.textContent).not.toMatch(/all clear|nothing waiting/i);
});

it("offers the other lead type when the one shown has nothing waiting", async () => {
  const onSide = vi.fn();
  await draw({
    jobs: [],
    open: { value: "0", href: "/leads" },
    other: "cold",
    onSide,
  });
  expect(host.textContent).toContain("Nothing waiting on Inbound");
  expect(host.textContent).not.toMatch(/all clear/i);
  await act(async () => host.querySelector("button")!.click());
  expect(onSide).toHaveBeenCalledWith("cold");
});

it("draws the same on the server as in the browser", async () => {
  const card = (
    <NeedsNow
      jobs={jobs}
      open={{ value: "31", href: "/leads?view=all&step=open_leads" }}
      side="inbound"
      settled
      known
    />
  );
  act(() => root.unmount());
  host.innerHTML = renderToString(card);
  const wrong = vi.fn();
  await act(async () => {
    root = hydrateRoot(host, card, { onRecoverableError: wrong });
  });
  expect(wrong).not.toHaveBeenCalled();
  expect(needs()).toHaveLength(4);
});

it("is a phone's alone: a computer keeps its own list and never shows both", () => {
  const own = readFileSync(
    join(process.cwd(), "app/dashboard/needs-now.module.css"),
    "utf8",
  );
  const floor = readFileSync(
    join(process.cwd(), "app/dashboard/team-floor.module.css"),
    "utf8",
  );
  expect(own).toMatch(/\n\.card \{\s*display: none;\s*\}/);
  expect(own).toMatch(
    /@media \(max-width: 899\.98px\) \{\s*\.card \{\s*display: grid;/,
  );
  expect(floor).toMatch(
    /@media \(max-width: 899\.98px\) \{\s*\.needsBlock > \.needsCard\[data-look="todo"\] \{\s*display: none;/,
  );
});

// Phone reports, 14 Dec 2026: a big number ran out of its place.
it("writes a big number the short way: whole to 9,999, then K and L", async () => {
  await draw({
    jobs: [
      { ...jobs[0], count: 9999 },
      { ...jobs[1], count: 45_120 },
      { ...jobs[2], count: 130_400 },
    ],
  });
  expect(
    needs().map((job) => job.querySelector("strong")?.textContent),
  ).toEqual(["9,999", "45.1K", "1.3 L"]);
});
