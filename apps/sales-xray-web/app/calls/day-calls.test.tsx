// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn() }));
vi.mock("../shell/app-router", () => ({ useAppRouter: () => router }));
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
import { callsFilter, PhoneCalls } from "./phone-calls";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const REPORT = "00000000-0000-4000-8000-000000000501";

const item = (
  id: string,
  side: "inbound" | "cold",
  event: Partial<LeadEvent>,
  report: ActivityItem["report"] = null,
): ActivityItem => ({
  event_id: id,
  lead_id: `lead-${id}`,
  lead_name: `asha sample ${id}`,
  stage_label: "Interested",
  side,
  report,
  event: {
    kind: "call",
    at: "2026-12-18T09:30:00Z",
    actor_name: "Meera Fictional",
    duration_seconds: 194,
    direction: "outgoing",
    via: "phone",
    submission_id: null,
    outcome: "connected",
    ...event,
  } as LeadEvent,
});

/** 105 connected Inbound calls over two pages, among calls the number never
 *  counted: Cold, not connected, coming in, and one sent twice. */
const CONNECTED = 105;
const connected = Array.from({ length: CONNECTED }, (_, index) =>
  item(
    `c${index}`,
    "inbound",
    {},
    index === 0 ? { id: REPORT, state: "ready", eta_s: null } : null,
  ),
);
const others = [
  item("cold", "cold", {}),
  item("missed", "inbound", {
    outcome: "not_connected",
    duration_seconds: null,
  }),
  item("in", "inbound", { direction: "incoming" }),
];

let container: HTMLDivElement;
let root: Root;
let asked: string[];
let answer: (url: URL) => Response;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const width = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: px >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? Infinity),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  router.push.mockClear();
  router.back.mockClear();
  asked = [];
  answer = (url) =>
    url.searchParams.get("before")
      ? json({
          items: [connected[59], ...connected.slice(60)],
          next_before: null,
          counts: {},
        })
      : json({
          items: [...others, ...connected.slice(0, 60)],
          next_before: "2026-12-18T09:00:00Z",
          counts: {},
        });
  width(360);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      asked.push(String(input));
      return answer(new URL(String(input), "https://example.test"));
    }),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Opens Calls at the address a number on Home links to. */
const open = async (
  address = "/analysis/calls?day=today&team=1&side=inbound&outcome=connected",
) => {
  const filter = callsFilter(
    new URL(address, "https://example.test").searchParams,
  );
  if (!filter) throw new Error("not a number's calls");
  await act(async () => root.render(<PhoneCalls filter={filter} />));
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
};
const rows = () => [
  ...container.querySelectorAll<HTMLAnchorElement>("a[data-call-key]"),
];
const back = () =>
  container.querySelector<HTMLAnchorElement>('a[aria-label="Back"]');

it("lists exactly the calls the number on Home counted, over every page", async () => {
  await open();
  expect(rows()).toHaveLength(CONNECTED);
  expect(new Set(rows().map((row) => row.dataset.callKey)).size).toBe(
    CONNECTED,
  );
  expect(container.querySelector("header")?.textContent).toContain(
    `${CONNECTED} calls`,
  );
  expect(container.querySelector("h2")?.textContent).toBe(
    "Today's calls · connected",
  );
  // The team's day: who called, and a report one tap away.
  expect(rows()[0].textContent).toContain("Meera called · 3:14");
  expect(rows()[0].getAttribute("href")).toContain(REPORT);
  expect(asked.every((url) => url.includes("team=1"))).toBe(true);
});

it("gives no talk time when nobody talked, and writes times as 3:00 pm", async () => {
  answer = () => json({ items: [others[1]], next_before: null, counts: {} });
  await open(
    "/analysis/calls?day=today&team=1&side=inbound&outcome=not_connected",
  );
  const head = container.querySelector("header")!.textContent;
  expect(head).toContain("1 call");
  expect(head).not.toContain("sec");
  expect(container.querySelector("time")?.textContent).toMatch(
    /^\d{1,2}:\d{2}\s[ap]m$/,
  );
});

it("goes back to where it was opened from, or to Calls when opened by a link", async () => {
  await open();
  const length = vi.spyOn(window.history, "length", "get");
  length.mockReturnValue(3);
  await act(async () => back()!.click());
  expect(router.back).toHaveBeenCalledOnce();
  length.mockReturnValue(1);
  const stay = (event: Event) => event.preventDefault();
  container.addEventListener("click", stay);
  await act(async () => back()!.click());
  container.removeEventListener("click", stay);
  expect(router.back).toHaveBeenCalledOnce();
  expect(back()!.getAttribute("href")).toBe("/analysis/calls");
});

it("a seller's own day says You, and asks only for their own calls", async () => {
  answer = () =>
    json({ items: [connected[1], others[1]], next_before: null, counts: {} });
  await open("/analysis/calls?day=today&side=inbound");
  expect(rows()).toHaveLength(2);
  expect(rows()[0].textContent).toContain("You called · 3:14");
  expect(rows()[0].textContent).not.toContain("Meera");
  expect(asked.some((url) => /team=|person=/.test(url))).toBe(false);
});

it.each([
  ["an empty day", () => json({ items: [], next_before: null, counts: {} })],
  ["a day that isn't theirs to see", () => json({}, 403)],
])("keeps the name of the list and the way back on %s", async (_, reply) => {
  answer = reply;
  await open();
  expect(container.querySelector("h2")?.textContent).toBe(
    "Today's calls · connected",
  );
  expect(back()).not.toBeNull();
  expect(container.textContent).toContain("No calls here.");
});

it("shows rows waiting on a slow network, then one way to try again", async () => {
  let fail!: () => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new TypeError("offline"));
        }),
    ),
  );
  await open();
  expect(back()).not.toBeNull();
  expect(container.textContent).not.toContain("No calls here.");
  await act(async () => fail());
  expect(container.querySelector("button")?.textContent).toBe("Try again");
  expect(back()).not.toBeNull();
});

it("leaves a computer's list as it was", async () => {
  width(1280);
  await open();
  expect(back()).toBeNull();
  expect(container.querySelector("header")).toBeNull();
  expect(
    container.querySelector('a[href="/analysis/calls"]')?.textContent,
  ).toContain("All calls");
});
