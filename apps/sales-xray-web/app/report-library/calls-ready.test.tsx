// @vitest-environment happy-dom
/**
 * Calls says where each report is (after-call spec S5/S6, owner 11 Dec 2026):
 * one chip per call, one calm line at the top for your newest call's report
 * being made, then ready with Open; the list reads again only while a report
 * is being made, and not while the page is hidden.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  prefetch: vi.fn(),
}));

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
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <div data-shell="">{children}</div>
  ),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: {
      personId: "00000000-0000-4000-8000-0000000000a1",
      sessionId: "00000000-0000-4000-8000-0000000000a2",
      tenantId: "00000000-0000-4000-8000-0000000000a3",
    },
    workspaces: [
      {
        tenant_id: "00000000-0000-4000-8000-0000000000a3",
        kind: "organisation",
      },
    ],
  }),
}));
vi.mock("../capture-setup/recording-check", () => ({
  RecordingLine: () => null,
}));
vi.mock("../capture-guard/recording-health-card", () => ({
  RecordingHealthCard: () => null,
}));
vi.mock("../calls/phone-calls", () => ({
  callsFilter: () => null,
  PhoneCalls: () => null,
}));
vi.mock("../calls/old-calls/old-calls-card", () => ({
  OldCallsCard: () => null,
}));
vi.mock("../display-clock", () => ({
  useDisplayDates: () => ({
    locale: "en-IN",
    timeZone: "Asia/Kolkata",
    today: "2026-10-03",
  }),
}));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));

import type { CallReady } from "../calls/ready-state";
import { forgetStrip } from "../calls/ready-strip";
import { setKeptStoreForTests, type KeptStore } from "../shell/kept-data";
import type { ReportRow } from "./report-filter";
import { ReportLibrary, statusWord } from "./report-library";
import { forgetReports, type readReports } from "./report-rows";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse("2026-10-03T12:00:00Z");
const id = (n: number) => `00000000-0000-4000-8000-0000000009${50 + n}`;

function reportRow(
  n: number,
  prospect: string,
  minutesAgo: number,
  report: CallReady | null,
  owner: string | null = null,
): ReportRow {
  const createdMs = NOW - minutesAgo * 60_000;
  const ready = report?.state === "ready";
  return {
    id: id(n),
    createdAt: new Date(createdMs).toISOString(),
    createdMs,
    day: "2026-10-03",
    prospect,
    topic: "Sales call",
    summary: null,
    durationSeconds: 548,
    status: ready ? "Report ready" : "Analysis in progress",
    ready,
    active: report?.state === "reading",
    source: "inbound_auto",
    saved: false,
    owner,
    needsReview: false,
    report,
  };
}

const reading = (n: number, eta: number): CallReady => ({
  id: id(n),
  state: "reading",
  etaSeconds: eta,
});
const done = (n: number): CallReady => ({
  id: id(n),
  state: "ready",
  etaSeconds: null,
});

let root: Root;
let host: HTMLDivElement;
let rows: ReportRow[];
let reads = 0;
let hidden = false;
const read: typeof readReports = async (_dates, _viewer, _signal, onPage) => {
  reads += 1;
  onPage?.(rows, true);
  return rows;
};

/** The phone's list; a computer's has its own checks (desk-calls.test.tsx). */
const onPhone = () =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 390 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  onPhone();
  forgetReports();
  forgetStrip();
  setKeptStoreForTests(null);
  reads = 0;
  hidden = false;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  rows = [
    reportRow(0, "Sunil Patil", 2, reading(0, 100)),
    reportRow(1, "Swapnil Kale", 19, {
      id: id(1),
      state: "short",
      etaSeconds: null,
    }),
    reportRow(2, "Meera Deshpande", 115, done(2)),
    {
      ...reportRow(3, "Neha Shah", 160, {
        id: id(3),
        state: "none",
        etaSeconds: null,
      }),
      status: "Data only · no report",
    },
  ];
  window.history.replaceState(null, "", "/analysis/calls");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
async function open() {
  await act(async () => root.render(<ReportLibrary read={read} />));
  await settle();
}
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const strip = () => host.querySelector<HTMLElement>("[data-ready-strip]");
const chip = (n: number) =>
  host.querySelector<HTMLElement>(
    `[data-report-card="${id(n)}"] [data-report-status]`,
  );
const shownWords = (node: HTMLElement | null) =>
  [...(node?.childNodes ?? [])]
    .filter(
      (child) =>
        child.nodeType === 3 ||
        (child as HTMLElement).hasAttribute?.("data-chip-word") ||
        (child as HTMLElement).getAttribute?.("aria-hidden") === "true",
    )
    .map((child) => child.textContent)
    .join("");

it("gives each call's report its chip", async () => {
  await open();
  expect(shownWords(chip(0))).toBe("Ready in ~2 min");
  expect(chip(0)?.textContent).toContain("Report: ready in about 2 min");
  expect(chip(0)?.dataset.ready).toBe("reading");
  expect(shownWords(chip(1))).toBe("Short call");
  expect(shownWords(chip(2))).toBe("Open report");
  expect(chip(2)?.dataset.tone).toBe("open");
  // Not analysed: as before.
  expect(shownWords(chip(3))).toBe("Data only");
  // One tap opens the report by its id.
  expect(
    host.querySelector(`[data-report-card="${id(2)}"] a`)?.getAttribute("href"),
  ).toBe(`/analysis/calls/${id(2)}/story`);
});

it("says the same as before for a call the server sends no report state for", () => {
  const plain = { ...reportRow(5, "Ravi Sample", 5, null), report: undefined };
  expect(statusWord({ ...plain, ready: true })).toEqual({
    word: "Report ready",
    tone: "good",
  });
  expect(statusWord({ ...plain, ready: false, active: true })).toEqual({
    word: "Analysing",
    tone: "calls",
  });
});

it("puts one calm line at the top, which turns ready with Open", async () => {
  await open();
  expect(strip()?.dataset.readyStrip).toBe("reading");
  expect(strip()?.textContent).toContain("Sunil Patil's report");
  expect(strip()?.textContent).toContain("Ready in about 2 min");
  // No steps, nothing to accept, no link while it is being made.
  expect(strip()?.querySelector("a, button")).toBeNull();
  // The report is ready by the list's next read, at its estimate.
  rows = [reportRow(0, "Sunil Patil", 2, done(0)), ...rows.slice(1)];
  await wait(100_000);
  expect(reads).toBe(2);
  expect(strip()?.dataset.readyStrip).toBe("ready");
  expect(strip()?.textContent).toContain("Sunil Patil's report is ready");
  const link = strip()?.querySelector("a");
  expect(link?.getAttribute("href")).toBe(`/analysis/calls/${id(0)}/story`);
  expect(link?.textContent).toContain("Open");
  // Opened: the line goes.
  await act(async () => link?.click());
  expect(strip()).toBeNull();
});

it("never names a teammate's call at the top", async () => {
  rows = [reportRow(0, "Sunil Patil", 2, reading(0, 100), "Rahul Example")];
  await open();
  expect(strip()).toBeNull();
});

it("reads again only while a report is being made, never while hidden", async () => {
  await open();
  expect(reads).toBe(1);
  hidden = true;
  await wait(30 * 60_000);
  expect(reads).toBe(1);
  // Seen again: one read now, then on as before.
  hidden = false;
  rows = rows.map((row) =>
    row.report?.state === "reading" ? { ...row, report: done(0) } : row,
  );
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await settle();
  expect(reads).toBe(2);
  // Nothing is being made now: no more reads.
  await wait(30 * 60_000);
  expect(reads).toBe(2);
});

it("says nothing of a report's minutes, or that one is ready, from the last time the app was open", async () => {
  type Kept = Awaited<ReturnType<KeptStore["all"]>>[number];
  const disk = new Map<string, Kept>();
  const start = async () => {
    await act(async () => root.unmount());
    root = createRoot(host);
    forgetReports();
    forgetStrip();
    setKeptStoreForTests({
      all: async () => [...disk.values()],
      put: async (entry) => {
        disk.set(entry.name, entry);
      },
      drop: async () => undefined,
      clear: async () => disk.clear(),
    });
  };
  await start();
  await open();
  expect(strip()?.textContent).toContain("Ready in about 2 min");
  // Three hours later, before the list is back.
  vi.setSystemTime(NOW + 3 * 3_600_000);
  let land: () => void = () => undefined;
  const slow: typeof readReports = (_dates, _viewer, _signal, onPage) =>
    new Promise((resolve) => {
      land = () => {
        onPage?.(rows, true);
        resolve(rows);
      };
    });
  await start();
  await act(async () => root.render(<ReportLibrary read={slow} />));
  await settle();
  expect(shownWords(chip(0))).toBe("Analysing");
  expect(shownWords(chip(2))).toBe("Open report");
  expect(strip()).toBeNull();
  rows = [reportRow(0, "Sunil Patil", 2, done(0)), ...rows.slice(1)];
  await act(async () => land());
  expect(shownWords(chip(0))).toBe("Open report");
  expect(strip()).toBeNull();
});
