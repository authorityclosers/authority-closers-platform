// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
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
import { headSaid } from "../shell/phone-head";
import { STEP_KEY } from "../shell/step-back";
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
  router.replace.mockClear();
  window.history.replaceState(null, "");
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
/** Back as the phone's bar has it, beside the list's name. */
const back = () => headSaid()?.onBack;
const dayLine = () => container.querySelector("h3")!.parentElement!.textContent;

it("lists exactly the calls the number on Home counted, over every page", async () => {
  await open();
  expect(rows()).toHaveLength(CONNECTED);
  expect(new Set(rows().map((row) => row.dataset.callKey)).size).toBe(
    CONNECTED,
  );
  expect(dayLine()).toContain(`${CONNECTED} calls`);
  expect(container.querySelector("h2")?.textContent).toBe(
    "Today's calls · connected",
  );
  // How long the call was, in words at the row's end (a phone's list).
  expect(rows()[0].textContent).toContain("3 min");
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
  expect(dayLine()).toContain("1 call");
  expect(dayLine()).not.toContain("sec");
  expect(container.querySelector("time")?.textContent).toMatch(
    /^\d{1,2}:\d{2}\s[ap]m$/,
  );
});

it("goes back to where it was opened from, or to Calls when opened by a link", async () => {
  await open();
  const stepped = vi
    .spyOn(window.history, "back")
    .mockImplementation(() => undefined);
  // The page before is another site's, or there is none.
  await act(async () => back()!());
  expect(stepped).not.toHaveBeenCalled();
  expect(router.replace).toHaveBeenCalledExactlyOnceWith("/analysis/calls");
  // The page before is the app's own.
  window.history.replaceState({ [STEP_KEY]: 2 }, "");
  await act(async () => back()!());
  expect(stepped).toHaveBeenCalledOnce();
  expect(router.replace).toHaveBeenCalledOnce();
  // One Back, in the bar where every page has it, and none in the page.
  expect(headSaid()).toMatchObject({
    title: "Today's calls · connected",
    up: "/analysis/calls",
  });
  expect(container.querySelector('a[href="/analysis/calls"]')).toBeNull();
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
  expect(back()).toBeTypeOf("function");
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
  expect(back()).toBeTypeOf("function");
  expect(container.textContent).not.toContain("No calls here.");
  await act(async () => fail());
  expect(container.querySelector("button")?.textContent).toBe("Try again");
  expect(back()).toBeTypeOf("function");
});

/** One day's calls on a computer: talked, no answer, and no recording. */
const deskRows = () => [
  ...container.querySelectorAll<HTMLElement>("article[data-call-key]"),
];
const seen = (row: HTMLElement) => {
  const copy = row.cloneNode(true) as HTMLElement;
  // The words a screen reader hears stand beside the ones on screen.
  copy.querySelectorAll("a > span").forEach((hidden) => hidden.remove());
  return copy.textContent ?? "";
};

it("a computer's list has Calls' own lines, and its bar the name and Back", async () => {
  width(1280);
  answer = () =>
    json({
      items: [
        connected[0],
        item(
          "quiet",
          "inbound",
          {},
          {
            id: null,
            state: "no_recording",
            eta_s: null,
          },
        ),
        others[1],
      ],
      next_before: null,
      counts: {},
    });
  await open("/analysis/calls?day=today&team=1&side=inbound");
  expect(headSaid()).toMatchObject({
    title: "Today's calls",
    up: "/analysis/calls",
  });
  // The bar's Back is the only one, and no second way to the same page.
  expect(container.querySelector('a[href="/analysis/calls"]')).toBeNull();
  expect(container.textContent).not.toContain("All calls");
  const [talked, quiet, missed] = deskRows();
  expect(deskRows()).toHaveLength(3);
  expect(seen(talked)).toContain("3 min 14 s · ");
  expect(seen(talked)).toContain("Open report");
  expect(seen(talked)).toContain("Meera");
  expect(talked.querySelector("a")?.getAttribute("href")).toContain(REPORT);
  expect(talked.querySelector("a")?.textContent).toContain(
    "Meera called · 3:14",
  );
  // One small mark, as on a phone, not the same words down the whole day.
  expect(quiet.querySelector('[title="No recording"] svg')).not.toBeNull();
  expect(seen(missed)).toContain("no answer");
  // Counted in the day's own line, as Calls counts a day.
  expect(container.textContent).toContain("3 calls · 6 min");
});

it("a computer's day counts itself only once it is read to its end", async () => {
  width(1280);
  answer = () =>
    json({
      items: [connected[0]],
      next_before: "2026-12-18T09:00:00Z",
      counts: {},
    });
  await open("/analysis/calls?day=today&team=1&side=inbound");
  expect(deskRows()).toHaveLength(1);
  expect(container.textContent).not.toContain("1 call ·");
  expect(container.textContent).toContain("Show more calls");
});

it("a computer's own phone calls are all there, day by day", async () => {
  width(1280);
  answer = () =>
    json({
      items: [
        item("in", "inbound", { direction: "incoming" }),
        ...connected.slice(1, 9),
        item("before", "cold", { at: "2026-12-16T09:30:00Z" }),
      ],
      next_before: null,
      counts: {},
    });
  await act(async () => root.render(<PhoneCalls />));
  await act(async () => Promise.resolve());
  expect(headSaid()?.title).toBe("Your phone calls");
  expect(deskRows()).toHaveLength(10);
  expect(seen(deskRows()[0])).toContain("They called");
  expect(container.querySelectorAll("section section")).toHaveLength(2);
  expect(container.querySelector('a[href="/leads?tab=work"]')).not.toBeNull();
});

it("lists a whole month's connected calls, asked for as the month's number counts them", async () => {
  answer = (url) =>
    json(
      url.searchParams.get("before")
        ? { items: connected.slice(60), next_before: null, counts: {} }
        : {
            items: connected.slice(0, 60),
            next_before: "2025-10-18T09:00:00Z",
            counts: {},
          },
    );
  await open("/analysis/calls?day=2025-10&team=1&outcome=connected");
  expect(asked).toHaveLength(2);
  for (const each of asked) {
    const params = new URL(each, "https://example.test").searchParams;
    expect(params.get("of")).toBe("2025-10");
    expect(params.get("outcome")).toBe("connected");
    expect(params.get("kind")).toBe("call");
    expect(params.get("team")).toBe("1");
    expect(params.has("day")).toBe(false);
  }
  expect(rows()).toHaveLength(CONNECTED);
  expect(container.querySelector("h2")?.textContent).toBe(
    "Calls in October 2025 · connected",
  );
});

it("reads no month from an address that names none", () => {
  for (const day of ["2026-13", "2026-1", "1999-10", "october"])
    expect(callsFilter(new URLSearchParams({ day }))).toBeNull();
});

/** A month in pages the test lets through one at a time. */
const paged = () => {
  const waiting: ((reply: Response | Error) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (input: string) =>
        new Promise<Response>((done, fail) => {
          asked.push(String(input));
          waiting.push((reply) =>
            reply instanceof Error ? fail(reply) : done(reply),
          );
        }),
    ),
  );
  return async (reply: Response | Error) => {
    await act(async () => waiting.shift()!(reply));
    await act(async () => Promise.resolve());
  };
};
const MONTH = "/analysis/calls?day=2025-10&team=1&outcome=connected";
const more = () =>
  container.querySelector<HTMLButtonElement>(
    '[data-sx-feature="calls_day_more"]',
  );

it("shows a month's newest calls at once, and no total until it has them all", async () => {
  const give = paged();
  await open(MONTH);
  await give(
    json({
      items: connected.slice(0, 60),
      next_before: "2025-10-18T09:00:00Z",
      counts: {},
    }),
  );
  expect(rows()).toHaveLength(60);
  expect(dayLine()).not.toContain("60 calls");
  expect(more()?.textContent).toBe("Loading more…");
  expect(more()?.disabled).toBe(true);
  await give(
    json({ items: connected.slice(60), next_before: null, counts: {} }),
  );
  expect(rows()).toHaveLength(CONNECTED);
  expect(dayLine()).toContain(`${CONNECTED} calls`);
  expect(more()).toBeNull();
});

it("keeps a month's calls when a later page doesn't come, and goes on from there", async () => {
  const give = paged();
  await open(MONTH);
  await give(
    json({
      items: connected.slice(0, 60),
      next_before: "2025-10-18T09:00:00Z",
      counts: {},
    }),
  );
  await give(json({}, 500));
  expect(rows()).toHaveLength(60);
  expect(container.textContent).not.toContain("didn't load");
  expect(more()?.textContent).toBe("Show more calls");
  await act(async () => more()!.click());
  expect(
    new URL(asked.at(-1)!, "https://e.test").searchParams.get("before"),
  ).toBe("2025-10-18T09:00:00Z");
  await give(
    json({ items: connected.slice(60), next_before: null, counts: {} }),
  );
  expect(rows()).toHaveLength(CONNECTED);
});

it("says no calls are here only once every page is read", async () => {
  const give = paged();
  await open("/analysis/calls?day=today&team=1&side=inbound&outcome=connected");
  await give(
    json({
      items: [others[0]],
      next_before: "2026-12-18T09:00:00Z",
      counts: {},
    }),
  );
  expect(container.textContent).not.toContain("No calls here.");
  await give(json({ items: [], next_before: null, counts: {} }));
  expect(container.textContent).toContain("No calls here.");
});

/** Opens a row of the month's second page, then comes Back to the list, whose
 *  first page has just arrived. The row then sits 300 px too high. */
const backToSecondPage = async () => {
  const pages = [
    {
      items: connected.slice(0, 60),
      next_before: "2025-10-18T09:00:00Z",
      counts: {},
    },
    { items: connected.slice(60), next_before: null, counts: {} },
  ];
  const give = paged();
  let top = 420;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return { top: this.dataset.callKey === "c80" ? top : 0 } as DOMRect;
    },
  );
  const scroll = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  await open(MONTH);
  await give(json(pages[0]));
  await give(json(pages[1]));
  await act(async () =>
    container.querySelector<HTMLElement>('[data-call-key="c80"]')!.click(),
  );
  await act(async () => root.unmount());
  top = 120;
  root = createRoot(container);
  await open(MONTH);
  await give(json(pages[0]));
  expect(scroll).not.toHaveBeenCalled();
  return { scroll, rest: () => give(json(pages[1])) };
};

it("puts the opened row back where it sat, also when a later page brings it", async () => {
  try {
    const { scroll, rest } = await backToSecondPage();
    await rest();
    expect(scroll).toHaveBeenCalledWith(0, -300);
  } finally {
    act(() => window.dispatchEvent(new Event("wheel")));
    vi.restoreAllMocks();
  }
});

it("leaves the page to a reader who scrolls before that page comes", async () => {
  try {
    const { scroll, rest } = await backToSecondPage();
    act(() => window.dispatchEvent(new Event("wheel")));
    await rest();
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});
