import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { callPath } from "../analysis-routes";
import { WorkspaceAccessContext } from "../workspace-access";
import type { WorkspaceAccessValue } from "../workspace-access";
import { CallsBeside } from "./calls-beside";
import { rememberReturn, returnAddress } from "./list-address";
import type { ReportRow } from "./report-filter";
import { forgetReports, shelveReports } from "./report-rows";

vi.mock("next/link", () => ({
  default: ({
    href,
    replace,
    prefetch,
    onClick,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    replace?: boolean;
    prefetch?: boolean;
  }) => (
    <a
      {...props}
      href={href}
      data-replace={replace ? "" : undefined}
      data-prefetch={String(prefetch)}
      onClick={(event) => {
        event.preventDefault();
        onClick?.(event);
      }}
    />
  ),
}));

const id = (n: number) => `0000000${n}-1111-4111-8111-111111111111`;
const row = (n: number, more: Partial<ReportRow> = {}): ReportRow =>
  ({
    id: id(n),
    prospect: `Fictional ${n}`,
    topic: "Rooftop",
    createdAt: new Date(2026, 11, 20 - n, 11, 0).toISOString(),
    createdMs: new Date(2026, 11, 20 - n, 11, 0).getTime(),
    durationSeconds: 300,
    ready: true,
    needsReview: n > 2,
    saved: false,
    outcome: null,
    owner: null,
    ownerId: null,
    summary: null,
    nextFocus: null,
    source: "phone",
    ...more,
  }) as unknown as ReportRow;

const context = { personId: "p1", sessionId: "s1", tenantId: "t1" };
const access = {
  status: "ready",
  authenticated: true,
  context,
  workspaces: [],
} as unknown as WorkspaceAccessValue;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  shelveReports(JSON.stringify(["p1", "s1", "t1"]), {
    rows: [1, 2, 3, 4].map((n) => row(n)).concat(row(5, { ready: false })),
    complete: true,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  forgetReports();
  vi.unstubAllGlobals();
});

const show = (n: number) =>
  act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={access}>
        <CallsBeside id={id(n)} pages={<p>All calls</p>} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
const rows = () => [
  ...host.querySelectorAll<HTMLAnchorElement>("[data-row-key]"),
];

it("shows the list the call came from, the open one marked, reports only", async () => {
  await show(2);
  expect(
    rows().map((each) => each.querySelector("strong")?.textContent),
  ).toEqual(["Fictional 1", "Fictional 2", "Fictional 3", "Fictional 4"]);
  expect(rows()[1].getAttribute("aria-current")).toBe("true");
  expect(rows()[0].getAttribute("href")).toBe(callPath(id(1)));
  // Back still leads to the list after any number of calls.
  expect(rows()[0].hasAttribute("data-replace")).toBe(true);
});

it("leaves the panel its pages when no list holds the call", async () => {
  await show(9);
  expect(rows()).toHaveLength(0);
  expect(host.textContent).toBe("All calls");
  await show(2);
  expect(host.textContent).not.toContain("All calls");
});

it("keeps to the filter it was opened with, for the next call too", async () => {
  rememberReturn("/analysis/calls?tab=review", id(3));
  await show(3);
  expect(rows()).toHaveLength(2);
  expect(rows()[1].getAttribute("href")).toBe(callPath(id(4)));
  await act(async () => rows()[1].click());
  expect(returnAddress(id(4))).toBe("/analysis/calls?tab=review");
});

it("moves with J and Enter, and leaves the arrows to the page", async () => {
  await show(2);
  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return event;
  };
  for (const each of rows())
    each.getClientRects = () => [{}] as unknown as DOMRectList;
  host.querySelector("ul")!.getClientRects = () =>
    [{}] as unknown as DOMRectList;
  expect(press("ArrowDown").defaultPrevented).toBe(false);
  press("j");
  expect(document.activeElement).toBe(rows()[2]);
});
