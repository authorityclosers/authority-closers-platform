// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({
    children,
    pageName,
    pageUp,
  }: {
    children: React.ReactNode;
    pageName?: string;
    pageUp?: string;
  }) => (
    <div data-bar={pageName} data-up={pageUp}>
      {children}
    </div>
  ),
}));

import { LeadsSkeleton, TableWait } from "./leads-skeleton";

// On a phone Chats takes the bell's place in the top bar on Leads. The outline
// says so too, or the bar changes when the page comes (22 Dec 2026).
it("sets the top bar as the page does while Leads loads", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<LeadsSkeleton />);
  const outline = host.querySelector('[aria-label="Loading leads"]');
  expect(outline?.getAttribute("aria-busy")).toBe("true");
  expect(outline?.hasAttribute("data-leads-chats-here")).toBe(true);
});

const drawn = (node: React.ReactElement) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(node);
  return host;
};

// Tasks, the Board and My work opened as a list of leads, under its name
// (23 Dec 2026).
it("opens a view inside Leads as that view, with its name and Back", () => {
  const leads = drawn(<LeadsSkeleton />);
  expect(leads.querySelector("[data-bar]")).toBeNull();
  const tasks = drawn(<LeadsSkeleton tab="tasks" />);
  expect(tasks.querySelector("[data-bar]")?.getAttribute("data-bar")).toBe(
    "Tasks",
  );
  expect(tasks.querySelector("[data-up]")?.getAttribute("data-up")).toBe(
    "/leads",
  );
  expect(tasks.querySelector('[aria-label="Loading Tasks"]')).not.toBeNull();
  expect(tasks.innerHTML).not.toContain("listLoadingRow");
  for (const [tab, name] of [
    ["board", "Board"],
    ["work", "My work"],
    ["numbers", "Analytics"],
  ])
    expect(
      drawn(<LeadsSkeleton tab={tab} />)
        .querySelector("[data-bar]")
        ?.getAttribute("data-bar"),
    ).toBe(name);
});

it("opens every other address of Leads as the list", () => {
  for (const tab of ["all", "to_call", "toString", null])
    expect(
      drawn(<LeadsSkeleton tab={tab} />).querySelector(
        '[aria-label="Loading leads"]',
      ),
      `${tab}`,
    ).not.toBeNull();
});

// The table came after a phone's five tall rows (23 Dec 2026).
it("waits as the table it becomes, and as cards where the window is a phone's", () => {
  const wait = drawn(<TableWait />);
  expect(wait.querySelectorAll('[class*="listLoadingRow"]')).toHaveLength(5);
  const heads = wait.querySelectorAll('[data-col="stage"]');
  // The head and sixteen rows, a tall window's worth.
  expect(heads).toHaveLength(17);
});
