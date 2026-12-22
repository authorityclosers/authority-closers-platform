// @vitest-environment happy-dom
/** Moving between reports on a computer: the way back, the call before and
 *  the call after, on fictional rows. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const place = vi.hoisted(() => ({ path: "" }));
const reads = vi.hoisted(() => ({
  rows: [] as unknown[],
  count: 0,
  /** Calls a page holds, and the pages asked for so far. */
  size: 0,
  pages: 0,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    replace,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    replace?: boolean;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href} data-replace={replace ? "" : undefined}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ usePathname: () => place.path }));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: "p", sessionId: "s", tenantId: "t" },
    workspaces: [],
  }),
}));
vi.mock("../display-clock", () => ({
  useDisplayDates: () => ({
    locale: "en-IN",
    timeZone: "Asia/Kolkata",
    today: "2026-11-13",
  }),
}));
vi.mock("./report-rows", async (original) => ({
  ...(await original<typeof import("./report-rows")>()),
  readReports: async (
    _dates: unknown,
    _viewer: unknown,
    signal: AbortSignal,
    onPage: (rows: unknown[], complete: boolean) => void,
  ) => {
    reads.count += 1;
    const size = reads.size || reads.rows.length;
    for (let end = size; ; end += size) {
      reads.pages += 1;
      onPage(reads.rows.slice(0, end), end >= reads.rows.length);
      if (end >= reads.rows.length) return reads.rows;
      await new Promise((done) => setTimeout(done, 10));
      if (signal.aborted) throw new Error("stopped");
    }
  },
}));

import {
  filtersFromAddress,
  listAddress,
  placeInList,
  rememberReturn,
  returnAddress,
  takeLastRead,
} from "./list-address";
import { NO_FILTERS, type ReportRow } from "./report-filter";
import { ReportNeighbours, ReportPager } from "./report-pager";
import { forgetReports, shelveReports } from "./report-rows";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const IDENTITY = JSON.stringify(["p", "s", "t"]);

function row(n: number, more: Partial<ReportRow> = {}): ReportRow {
  const createdMs = Date.parse("2026-11-13T10:00:00Z") - n * 60_000;
  return {
    id: id(n),
    createdAt: new Date(createdMs).toISOString(),
    createdMs,
    day: "2026-11-13",
    prospect: `Example ${n}`,
    topic: "Sales call",
    summary: null,
    durationSeconds: 60 * n,
    status: "Report ready",
    ready: true,
    active: false,
    source: "inbound_auto",
    saved: false,
    owner: null,
    ownerId: "p",
    ...more,
  };
}

const ROWS = [
  row(1),
  row(2, { owner: "Sneha Sample", ownerId: "q" }),
  row(3, { ready: false, needsReview: true }),
  row(4, { owner: "Sneha Sample", ownerId: "q" }),
  row(5),
];

describe("a call's place in its list", () => {
  it("follows the list's order and passes over calls with no report", () => {
    const at = placeInList(ROWS, id(2), "/analysis/calls");
    expect(at?.previous?.id).toBe(id(1));
    expect(at?.next?.id).toBe(id(4));
    expect([at?.at, at?.total]).toEqual([2, 4]);
  });

  it("keeps to the list's own filters", () => {
    const at = placeInList(ROWS, id(2), "/analysis/calls?seller=q");
    expect(at?.previous).toBeNull();
    expect(at?.next?.id).toBe(id(4));
    expect(at?.total).toBe(2);
    expect(placeInList(ROWS, id(5), "/analysis/calls?seller=q")).toBeNull();
    expect(placeInList(ROWS, id(5), "/analysis/calls?seller=me")?.total).toBe(
      2,
    );
  });

  it("reads and writes one seller in the list's address", () => {
    const filters = filtersFromAddress(new URLSearchParams("seller=q&q=asha"));
    expect(filters).toEqual({ ...NO_FILTERS, query: "asha", seller: "q" });
    expect(listAddress(new URLSearchParams(), "all", filters)).toBe(
      "/analysis/calls?q=asha&seller=q",
    );
    // Anything else in its place is no seller.
    expect(
      filtersFromAddress(new URLSearchParams("seller=%3Cb%3E")).seller,
    ).toBeUndefined();
  });

  it("goes back to the list only for the call opened from it", () => {
    rememberReturn("/analysis/calls?type=manual", id(2));
    expect(returnAddress(id(2))).toBe("/analysis/calls?type=manual");
    expect(returnAddress(id(4))).toBe("/analysis/calls");
  });
});

describe("the report's own row", () => {
  let host: HTMLDivElement;
  let root: Root;
  const width = (px: number) =>
    (
      window as unknown as {
        happyDOM: { setViewport: (size: { width: number }) => void };
      }
    ).happyDOM.setViewport({ width: px });

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    forgetReports();
    reads.rows = ROWS;
    reads.count = 0;
    reads.size = 0;
    reads.pages = 0;
    width(1440);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    width(1024);
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  const show = async (n: number) => {
    place.path = `/analysis/calls/${id(n)}`;
    await act(async () =>
      root.render(
        <>
          <ReportPager />
          <ReportNeighbours />
        </>,
      ),
    );
  };
  const link = (label: string) =>
    [...host.querySelectorAll<HTMLAnchorElement>("a")].find(
      (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
    );

  it("leads back to the list it came from and on to its neighbours", async () => {
    shelveReports(IDENTITY, { rows: ROWS, complete: true });
    rememberReturn("/analysis/calls?seller=q", id(2));
    await show(2);
    expect(link("Calls")?.getAttribute("href")).toBe(
      "/analysis/calls?seller=q",
    );
    expect(host.textContent).toContain("1 of 2");
    const next = link("Next call: Example 4");
    expect(next?.getAttribute("href")).toBe(`/analysis/calls/${id(4)}`);
    // It takes this report's place in the history: Back leads to the list.
    expect(next?.dataset.replace).toBe("");
    expect(host.querySelector("[aria-label^='Previous call']")).toBeNull();
    // Going on keeps the same list around the next report.
    host.addEventListener("click", (event) => event.preventDefault());
    await act(async () => next?.click());
    expect(returnAddress(id(4))).toBe("/analysis/calls?seller=q");
    // After the report's last line the same call waits as a tile.
    const tiles = host.querySelectorAll("nav[aria-label='More calls'] a");
    expect(tiles).toHaveLength(1);
    expect(tiles[0].textContent).toContain("Example 4");
  });

  it("tells the list which call was just read, on either way back", async () => {
    shelveReports(IDENTITY, { rows: ROWS, complete: true });
    rememberReturn("/analysis/calls", id(2));
    await show(2);
    host.addEventListener("click", (event) => event.preventDefault());
    await act(async () => link("Calls")?.click());
    expect(takeLastRead(id(2))).toBe(true);
    expect(takeLastRead(id(2))).toBe(false);
    // The browser's own Back, and only when it leads to the list.
    window.history.replaceState(null, "", "/analysis/calls");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(takeLastRead(id(2))).toBe(true);
    window.history.replaceState(null, "", "/leads");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(takeLastRead(id(2))).toBe(false);
  });

  it("reads the list quietly when the report was opened another way", async () => {
    await show(4);
    expect(link("Calls")?.getAttribute("href")).toBe("/analysis/calls");
    expect(host.textContent).not.toContain(" of ");
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(reads.count).toBe(1);
    expect(host.textContent).toContain("3 of 4");
    expect(link("Previous call: Example 2")).toBeTruthy();
  });

  it("reads on until the call after this one is known", async () => {
    // This call is the last of the first page of two.
    reads.rows = [row(1), row(2), row(3), row(4), row(5), row(6)];
    reads.size = 2;
    await show(2);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(link("Next call: Example 3")?.getAttribute("href")).toBe(
      `/analysis/calls/${id(3)}`,
    );
    expect(host.textContent).toContain("2 of 4+");
    // Then it stops: the rest of the list isn't read.
    expect([reads.count, reads.pages]).toEqual([1, 2]);
  });

  it("stops looking after three pages for a call the list doesn't hold", async () => {
    reads.rows = Array.from({ length: 12 }, (_, at) => row(at + 1));
    reads.size = 1;
    await show(99);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect([reads.count, reads.pages]).toEqual([1, 3]);
    expect(host.textContent).not.toContain(" of ");
  });

  it("reads to the end for the last call of the list", async () => {
    reads.rows = [row(1), row(2), row(3), row(4), row(5)];
    reads.size = 1;
    await show(5);
    // Further down than three pages it has no place, and nothing is wrong.
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(reads.pages).toBe(3);
    forgetReports();
    reads.pages = 0;
    reads.size = 3;
    await act(async () => root.render(null));
    await show(5);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(host.textContent).toContain("5 of 5");
    expect(link("Previous call: Example 4")).toBeTruthy();
    expect(host.querySelector("[aria-label^='Next call']")).toBeNull();
    expect(reads.pages).toBe(2);
  });

  it("draws nothing on a phone and nothing on another page", async () => {
    shelveReports(IDENTITY, { rows: ROWS, complete: true });
    width(390);
    await show(2);
    expect(host.innerHTML).toBe("");
    await act(async () => width(1440));
    place.path = "/analysis/sample";
    await act(async () => root.render(<ReportPager key="other" />));
    expect(host.innerHTML).toBe("");
  });
});
