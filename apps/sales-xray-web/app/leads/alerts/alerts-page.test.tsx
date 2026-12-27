// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

import { setKeptStoreForTests } from "../../shell/kept-data";
import { WorkspaceAccessContext } from "../../workspace-access";
import { takeHandedLead } from "../lead-handoff";
import { AlertsView } from "./alerts-page";
import { SummaryView, talk } from "../summary/summary-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  push.mockClear();
  window.history.replaceState(null, "");
});

const answer = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

// Competitor teardown 19 (1 Nov 2026): each alert opens its exact list, and a
// lead in it opens on Leads. Fictional names.
it("lists what an alert is about, and opens a lead on Leads", async () => {
  const fetch = answer({
    kind: "missed_call",
    title: "Missed calls not returned in 30 min",
    items: [
      {
        lead_id: "lead-1",
        person_id: null,
        name: "asha fictional",
        seller: "rohan example",
        since: "2026-10-28T10:30:00Z",
      },
    ],
    more: 0,
  });
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<AlertsView initialKind="missed_call" />));
  expect(fetch).toHaveBeenCalledWith(
    "/v1/lead-desk/owner-alerts/list?kind=missed_call",
    expect.anything(),
  );
  expect(host.textContent).toContain("Missed calls not returned in 30 min");
  const row = host.querySelector<HTMLButtonElement>("ul button")!;
  expect(row.textContent).toContain("Asha Fictional");
  expect(row.textContent).toContain("Rohan Example · Called 28 Oct");
  act(() => row.click());
  expect(push).toHaveBeenCalledWith("/leads");
  // The lead's Back comes back to this list.
  expect(takeHandedLead()).toMatchObject({ leadId: "lead-1", back: true });
});

it("shows the list of an alert opened while another one is on screen", async () => {
  const fetch = answer({ kind: "missed_call", title: "", items: [], more: 0 });
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<AlertsView initialKind="missed_call" />));
  await act(async () => root.render(<AlertsView initialKind="first_call" />));
  expect(fetch).toHaveBeenLastCalledWith(
    "/v1/lead-desk/owner-alerts/list?kind=first_call",
    expect.anything(),
  );
});

it("comes back to the lead that was opened, not to the top", async () => {
  const lead = (n: number) => ({
    lead_id: `lead-${n}`,
    person_id: null,
    name: `sample ${n}`,
    seller: null,
    since: "2026-10-28T10:30:00Z",
  });
  const body = {
    kind: "missed_call",
    title: "Missed calls",
    items: [1, 2, 3].map(lead),
    more: 0,
  };
  vi.stubGlobal("fetch", answer(body));
  const seen: (string | undefined)[] = [];
  const shown = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(function (this: HTMLElement) {
      seen.push(this.dataset.leftRow);
    });
  const open = () =>
    act(async () => root.render(<AlertsView initialKind="missed_call" />));
  await open();
  expect(seen).toEqual([]);
  act(() => host.querySelectorAll<HTMLButtonElement>("ul button")[2].click());
  act(() => root.unmount());
  root = createRoot(host);
  vi.stubGlobal("fetch", answer(body));
  await open();
  expect(seen).toEqual(["lead-3"]);
  shown.mockRestore();
});

it("says when nothing waits, and keeps sellers out", async () => {
  vi.stubGlobal(
    "fetch",
    answer({
      kind: "seller_idle",
      title: "Sellers with no call for 45 min",
      items: [],
      more: 0,
    }),
  );
  await act(async () => root.render(<AlertsView initialKind="seller_idle" />));
  expect(host.textContent).toContain(
    "No seller has gone 45 minutes without a call",
  );
  vi.stubGlobal("fetch", answer({ detail: "Only owners and admins" }, 403));
  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<AlertsView initialKind="first_call" />));
  expect(host.textContent).toContain("Alerts are for whoever leads the team.");
});

// Teardown 20: the page the 7 PM summary opens.
it("shows today per seller, with calls missing a recording called out", async () => {
  expect(talk(65 * 60)).toBe("1 h 5 min");
  vi.stubGlobal(
    "fetch",
    answer({
      day: "2026-11-01",
      totals: { sellers: 1, tried: 12, connected: 8, wins: 1 },
      sellers: [
        {
          person_id: "p1",
          name: "priya sample",
          tried: 12,
          connected: 8,
          talk_seconds: 1440,
          follow_ups_done: 3,
          wins: 1,
          no_recording: 2,
        },
      ],
    }),
  );
  await act(async () => root.render(<SummaryView />));
  const row = host.querySelector('[aria-label="Each seller today"] li')!;
  expect(row.textContent).toContain("Priya Sample");
  expect(
    row.querySelector('a[data-figure="missing"]')?.getAttribute("href"),
  ).toBe("/analysis/calls?day=today&person=p1&outcome=no_recording");
  expect(row.textContent).toContain("12 tried");
  expect(row.textContent).toContain("24 min talk");
  expect(row.textContent).toContain("3 follow-ups");
  expect(row.textContent).toContain("2 calls without a recording");
});

it("gives every seller the same figures, and says when a seller has none yet", async () => {
  const seller = {
    tried: 0,
    connected: 0,
    talk_seconds: 0,
    follow_ups_done: 0,
    wins: 0,
    no_recording: 0,
  };
  vi.stubGlobal(
    "fetch",
    answer({
      day: "2026-11-01",
      totals: { sellers: 2, tried: 4, connected: 1, wins: 0 },
      sellers: [
        {
          ...seller,
          person_id: "p1",
          name: "priya sample",
          tried: 4,
          connected: 1,
          messages: 2,
        },
        { ...seller, person_id: "p2", name: "ravi sample" },
      ],
    }),
  );
  await act(async () => root.render(<SummaryView />));
  const rows = [
    ...host.querySelectorAll('[aria-label="Each seller today"] > li'),
  ];
  const figures = (row: Element) =>
    [...row.querySelectorAll("[data-figure]")].map((figure) =>
      figure.getAttribute("data-figure"),
    );
  expect(figures(rows[0])).toContain("messages");
  expect(figures(rows[1])).toEqual(figures(rows[0]));
  // A number opens its calls; nothing stands behind a nought.
  expect(
    rows[0].querySelector('a[data-figure="connected"]')?.getAttribute("href"),
  ).toBe("/analysis/calls?day=today&person=p1&outcome=connected");
  expect(rows[1].querySelector("a")).toBeNull();
  expect(rows[0].textContent).not.toContain("Nothing yet");
  expect(rows[1].textContent).toContain("Nothing yet");
});

it("keeps the last list when it can't be read again, says from when, and reads it again on a tap", async () => {
  setKeptStoreForTests({
    all: async () => [],
    put: async () => undefined,
    drop: async () => undefined,
    clear: async () => undefined,
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T18:40:00+05:30"));
  const list = (name: string) => ({
    kind: "missed_call",
    title: "Missed calls",
    items: [
      {
        lead_id: "lead-1",
        person_id: null,
        name,
        seller: null,
        since: "2026-12-21T10:30:00Z",
      },
    ],
    more: 0,
  });
  const show = async () => {
    await act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: {
              personId: "asha",
              sessionId: "s1",
              tenantId: "demo-homes",
            },
            retry: () => undefined,
          }}
        >
          <AlertsView initialKind="missed_call" />
        </WorkspaceAccessContext.Provider>,
      ),
    );
    await act(async () => Promise.resolve());
  };
  const again = () =>
    [...host.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Try again"),
    );
  try {
    vi.stubGlobal("fetch", answer(list("meera fictional")));
    await show();
    expect(again()).toBeUndefined();
    await act(async () => root.render(null));
    vi.setSystemTime(new Date("2026-12-22T09:00:00+05:30"));
    vi.stubGlobal("fetch", answer({}, 500));
    await show();
    expect(host.textContent).toContain("Meera Fictional");
    expect(host.textContent).toContain("The new list didn't load");
    expect(host.textContent).toContain(
      "What you see is from yesterday, 6:40\u00a0pm.",
    );
    // It fails again: the same words, the same rows.
    await act(async () => again()!.click());
    await act(async () => Promise.resolve());
    expect(host.textContent).toContain("Meera Fictional");
    expect(host.textContent).toContain("from yesterday, 6:40\u00a0pm.");
    vi.stubGlobal("fetch", answer(list("karan example")));
    await act(async () => again()!.click());
    await act(async () => Promise.resolve());
    expect(host.textContent).toContain("Karan Example");
    expect(host.textContent).not.toContain("didn't load");
    // No longer theirs to see: the rows go, with no line about before.
    await act(async () => root.render(null));
    vi.stubGlobal("fetch", answer({}, 403));
    await show();
    expect(host.textContent).not.toContain("Karan Example");
    expect(host.textContent).not.toContain("What you see is from");
  } finally {
    setKeptStoreForTests(null);
    vi.useRealTimers();
  }
});
