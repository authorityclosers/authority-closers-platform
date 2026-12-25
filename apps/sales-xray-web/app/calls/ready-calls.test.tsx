// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("../shell/app-router", () => ({ useAppRouter: () => ({ push }) }));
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
vi.mock("../notice-center", () => ({ notify: () => undefined }));

import type { ActivityItem, LeadEvent } from "../leads/leads-client";
import { CallRows, rowFromActivity } from "./call-rows";
import { PhoneCalls } from "./phone-calls";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number) => `00000000-0000-4000-8000-0000000005${10 + n}`;
const event = (extra: Partial<LeadEvent> = {}): LeadEvent =>
  ({
    kind: "call",
    at: "2026-10-27T09:30:00Z",
    actor_name: "Meera Fictional",
    duration_seconds: 194,
    connected: true,
    direction: "outgoing",
    via: "phone",
    submission_id: null,
    ...extra,
  }) as LeadEvent;
const item = (
  n: number,
  lead: string,
  report: ActivityItem["report"],
  extra: Partial<LeadEvent> = {},
): ActivityItem => ({
  event_id: `e${n}`,
  lead_id: `lead-${n}`,
  lead_name: lead,
  stage_label: "Interested",
  report,
  event: event({
    submission_id: report?.id ?? null,
    at: `2026-10-27T09:${30 - n}:00Z`,
    ...extra,
  }),
});

/** One call of each report state, newest first. */
function fiveStates(sunil: ActivityItem["report"]): ActivityItem[] {
  return [
    item(0, "sunil patil", sunil),
    item(1, "swapnil kale", { id: id(1), state: "short", eta_s: null }),
    item(2, "meera deshpande", { id: id(2), state: "ready", eta_s: null }),
    item(3, "rahul kulkarni", null, {
      connected: false,
      duration_seconds: null,
    }),
    item(4, "neha shah", { id: null, state: "no_recording", eta_s: null }),
    item(5, "anil naik", { id: id(5), state: "none", eta_s: null }),
  ];
}

let container: HTMLDivElement;
let root: Root;
let items: ActivityItem[];
let reads: string[];
let hidden = false;

beforeEach(() => {
  // A phone's chips; a computer's words are in day-calls.test.tsx.
  (
    window as unknown as {
      happyDOM: { setViewport: (size: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 390 });
  vi.useFakeTimers({ shouldAdvanceTime: false });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  push.mockClear();
  hidden = false;
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  reads = [];
  items = fiveStates({ id: id(0), state: "reading", eta_s: 100 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const path = String(url);
      if (path.includes("/activity")) reads.push(path);
      return new Response(
        JSON.stringify(
          path.includes("/activity")
            ? { items, next_before: null, counts: { call: items.length } }
            : { detail: "none" },
        ),
        {
          status: path.includes("/activity") ? 200 : 404,
          headers: { "content-type": "application/json" },
        },
      );
    }),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rows = () => [
  ...container.querySelectorAll<HTMLAnchorElement>("a[data-call-key]"),
];
const chipOf = (row: HTMLElement) =>
  row.querySelector("time")?.nextElementSibling ?? null;
const shown = (row: HTMLElement) =>
  [...(chipOf(row)?.childNodes ?? [])]
    .filter(
      (node) =>
        node.nodeType === 3 ||
        (node as HTMLElement).getAttribute?.("aria-hidden") === "true",
    )
    .map((node) => node.textContent)
    .join("");

it("says where each call's report is, in one chip at its end", async () => {
  await act(async () => root.render(<PhoneCalls />));
  const [sunil, swapnil, meera, rahul, neha, anil] = rows();
  expect(shown(sunil)).toBe("Ready in ~2 min");
  // A screen reader hears it in words.
  expect(chipOf(sunil)?.textContent).toContain("Report: ready in about 2 min");
  expect(shown(swapnil)).toBe("Short call");
  expect(shown(meera)).toBe("Open report");
  // Not connected: no chip; the red line is the reason.
  expect(chipOf(rahul)).toBeNull();
  expect(shown(neha)).toBe("No recording");
  // Not analysed: nothing new (today's Report chip for a saved call).
  expect(shown(anil)).toBe("Report");
  expect(sunil.dataset.ready).toBe("reading");
  expect(neha.dataset.ready).toBe("no_recording");
  // The call's voice is at work in the one chip whose report is being made.
  expect(
    rows().filter((row) => row.querySelector('[data-state="working"]')),
  ).toEqual([sunil]);
});

it("keeps the chip to its words on a narrow phone, so the call's line beside it stays on one line", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  await act(async () => root.render(<PhoneCalls />));
  const [sunil] = rows();
  expect(shown(sunil)).toBe("Ready ~2 min");
  expect(chipOf(sunil)?.querySelector("[data-state]")).toBeNull();
});

it("opens a ready report in one tap, by the id its state names", async () => {
  await act(async () => root.render(<PhoneCalls />));
  const meera = rows()[2];
  expect(meera.getAttribute("href")).toBe(`/analysis/calls/${id(2)}/story`);
  expect(meera.dataset.sxAction).toBe("report_open");
  // A call with no recording still opens its lead, at that call, where a
  // recording can be added by hand.
  const neha = rows()[4];
  expect(neha.dataset.sxAction).toBe("lead_open");
  await act(async () => neha.click());
  expect(push).toHaveBeenCalledWith("/leads");
});

it("reads again at the report's estimate, then stops once it is ready", async () => {
  await act(async () => root.render(<PhoneCalls />));
  expect(reads).toHaveLength(1);
  await act(async () => vi.advanceTimersByTime(99_000));
  expect(reads).toHaveLength(1);
  items = fiveStates({ id: id(0), state: "ready", eta_s: null });
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(reads).toHaveLength(2);
  expect(shown(rows()[0])).toBe("Open report");
  // Nothing is being made: no more reads.
  await act(async () => vi.advanceTimersByTime(10 * 60_000));
  expect(reads).toHaveLength(2);
});

it("backs off while a report is still being made", async () => {
  items = fiveStates({ id: id(0), state: "reading", eta_s: 15 });
  await act(async () => root.render(<PhoneCalls />));
  await act(async () => vi.advanceTimersByTime(15_000));
  expect(reads).toHaveLength(2);
  await act(async () => vi.advanceTimersByTime(29_000));
  expect(reads).toHaveLength(2);
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(reads).toHaveLength(3);
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(reads).toHaveLength(4);
});

it("stops while the page is hidden and reads once it is seen again", async () => {
  await act(async () => root.render(<PhoneCalls />));
  hidden = true;
  await act(async () => vi.advanceTimersByTime(30 * 60_000));
  expect(reads).toHaveLength(1);
  hidden = false;
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(reads).toHaveLength(2);
});

it("never reads again when no report is being made", async () => {
  items = fiveStates({ id: id(0), state: "ready", eta_s: null });
  await act(async () => root.render(<PhoneCalls />));
  await act(async () => vi.advanceTimersByTime(30 * 60_000));
  expect(reads).toHaveLength(1);
});

it("keeps today's Report chip where a list doesn't ask for report states (Home)", async () => {
  await act(async () =>
    root.render(
      <CallRows
        rows={fiveStates({ id: id(0), state: "reading", eta_s: 100 }).map(
          (call) => rowFromActivity(call),
        )}
        now={new Date("2026-10-27T12:00:00Z")}
        label="Recent"
        days={false}
      />,
    ),
  );
  const chips = rows().map((row) => chipOf(row)?.textContent ?? null);
  expect(chips).toEqual(["Report", "Report", "Report", null, null, "Report"]);
  expect(rows().every((row) => row.dataset.ready === undefined)).toBe(true);
});
