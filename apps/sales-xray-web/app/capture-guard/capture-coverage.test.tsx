import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  CaptureCoveragePanel,
  CaptureCoverageView,
  type CaptureCoverage,
} from "./capture-coverage";
import { WorkspaceAccessContext } from "../workspace-access";
import { COVERAGE_COPY } from "./capture-coverage-copy";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const value: CaptureCoverage = {
  periods: [
    { days: 7, answered: 4, found: 0, rate: 0 },
    { days: 30, answered: 0, found: 0, rate: null },
    { days: 90, answered: 4, found: 2, rate: 50 },
  ],
  notes: { unmatched_calls: 2, dials_without_outcome: 3, no_sync_24h: true },
  truncated: true,
};
let root: Root | undefined;
let host: HTMLDivElement;
async function render(view: React.ReactNode) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(view));
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it.each([
  [
    "en",
    "Recording found · 7 days 0% (0 of 4)",
    "Recording found · 90 days 50% (2 of 4)",
  ],
  [
    "hi",
    "रिकॉर्डिंग मिली · 7 दिन 0% (4 में से 0)",
    "रिकॉर्डिंग मिली · 90 दिन 50% (4 में से 2)",
  ],
  [
    "mr",
    "रेकॉर्डिंग मिळाली · 7 दिवस 0% (4 पैकी 0)",
    "रेकॉर्डिंग मिळाली · 90 दिवस 50% (4 पैकी 2)",
  ],
] as const)(
  "keeps compact %s periods, no-call distinction and quality caveats",
  async (language, first, last) => {
    await render(
      <CaptureCoverageView value={value} language={language} compact />,
    );
    // The phone's marks repeat the notes as pictures, hidden from a reader.
    const rows = [...host.querySelectorAll("li")]
      .filter((li) => !li.closest('[aria-hidden="true"]'))
      .map((li) => li.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe(first);
    expect(rows[2]).toBe(last);
    expect(rows[1]).toContain(COVERAGE_COPY[language].noCalls);
    expect(rows[1]).not.toContain("0%");
    for (const line of [
      "quality",
      "unconfirmed",
      "noOutcome",
      "includes",
      "noSync",
      "truncated",
    ] as const)
      expect(host.textContent).toContain(COVERAGE_COPY[language][line]);
    expect(host.querySelector("[lang]")?.getAttribute("lang")).toBe(language);
  },
);
it("uses browser language and updates on languagechange without another data read", async () => {
  let locale = "hi-IN";
  vi.spyOn(navigator, "language", "get").mockImplementation(() => locale);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => Response.json(value)),
  );
  await render(
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          personId: "fictional-member",
          tenantId: "fictional-workspace",
          sessionId: "fictional-session",
        },
        retry: () => {},
      }}
    >
      <CaptureCoveragePanel />
    </WorkspaceAccessContext.Provider>,
  );
  expect(host.querySelector("h2")?.textContent).toBe(
    COVERAGE_COPY.hi.short.title,
  );
  for (const [next, title] of [
    ["mr-IN", COVERAGE_COPY.mr.short.title],
    ["en-IN", COVERAGE_COPY.en.short.title],
    ["fr-FR", COVERAGE_COPY.en.short.title],
  ]) {
    locale = next;
    await act(async () => window.dispatchEvent(new Event("languagechange")));
    expect(host.querySelector("h2")?.textContent).toBe(title);
  }
  expect(fetch).toHaveBeenCalledOnce();
});

it("waits for its counts without calling them missing, and keeps them when a later read fails", async () => {
  vi.useFakeTimers();
  let answer: (response: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() => new Promise<Response>((done) => (answer = done))),
  );
  const missing = COVERAGE_COPY.en.unavailable;
  await render(
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          personId: "fictional-member",
          tenantId: "fictional-workspace",
          sessionId: "fictional-session",
        },
        retry: () => {},
      }}
    >
      <CaptureCoveragePanel />
    </WorkspaceAccessContext.Provider>,
  );
  expect(host.textContent).not.toContain(missing);
  await act(async () => answer(Response.json(value)));
  expect(host.textContent).toContain("50%");
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => answer(new Response("{}", { status: 503 })));
  expect(host.textContent).toContain("50%");
  expect(host.textContent).not.toContain(missing);
  vi.useRealTimers();
});

it("has one short name on a phone and on a computer, and says that old calls are left out", async () => {
  for (const phone of [true, false]) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: phone && query.includes("max-width"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Response.json(value)),
    );
    await render(
      <WorkspaceAccessContext.Provider
        key={String(phone)}
        value={{
          status: "ready",
          authenticated: true,
          context: {
            personId: "fictional-member",
            tenantId: "fictional-workspace",
            sessionId: "fictional-session",
          },
          retry: () => {},
        }}
      >
        <CaptureCoveragePanel />
      </WorkspaceAccessContext.Provider>,
    );
    expect(host.querySelector("h2")?.textContent).toBe(
      COVERAGE_COPY.en.short.title,
    );
    expect(host.querySelector("[data-shown]")?.textContent).toBe(
      COVERAGE_COPY.en.truncated,
    );
  }
});

it("marks only the notes that have something to say", async () => {
  const marks = () =>
    [...host.querySelectorAll('ul[aria-hidden="true"] li')].map(
      (li) => li.textContent,
    );
  await render(<CaptureCoverageView value={value} compact />);
  expect(marks()).toEqual(["24 hNot synced", "3No outcome", "2Unconfirmed"]);
  await render(
    <CaptureCoverageView
      value={{
        ...value,
        notes: {
          unmatched_calls: 0,
          dials_without_outcome: 5,
          no_sync_24h: false,
        },
      }}
      compact
    />,
  );
  expect(marks()).toEqual(["5No outcome"]);
  await render(
    <CaptureCoverageView
      value={{
        ...value,
        notes: {
          unmatched_calls: 0,
          dials_without_outcome: 0,
          no_sync_24h: false,
        },
      }}
      compact
    />,
  );
  expect(marks()).toEqual([]);
});

it("has no card for someone who makes no calls, and keeps it while there is something to say", async () => {
  const none: CaptureCoverage = {
    periods: value.periods.map((period) => ({
      ...period,
      answered: 0,
      found: 0,
      rate: null,
    })),
    notes: {
      unmatched_calls: 0,
      dials_without_outcome: 0,
      no_sync_24h: false,
    },
    truncated: false,
  };
  for (const [name, answer, shown] of [
    ["no calls", none, false],
    [
      "a missed sync",
      { ...none, notes: { ...none.notes, no_sync_24h: true } },
      true,
    ],
    ["calls", value, true],
  ] as const) {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => Response.json(answer)),
    );
    await render(
      <WorkspaceAccessContext.Provider
        key={name}
        value={{
          status: "ready",
          authenticated: true,
          context: {
            personId: "fictional-member",
            tenantId: "fictional-workspace",
            sessionId: "fictional-session",
          },
          retry: () => {},
        }}
      >
        <CaptureCoveragePanel />
      </WorkspaceAccessContext.Provider>,
    );
    expect(Boolean(host.querySelector("h2")), name).toBe(shown);
  }
});

it("says in one row on Growth's phone that no recording was found, and where to set it up", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () =>
      Response.json({
        ...value,
        periods: value.periods.map((period) => ({
          ...period,
          found: 0,
          rate: period.answered ? 0 : null,
        })),
      }),
    ),
  );
  await render(
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          personId: "fictional-member",
          tenantId: "fictional-workspace",
          sessionId: "fictional-session",
        },
        retry: () => {},
      }}
    >
      <CaptureCoveragePanel visual />
    </WorkspaceAccessContext.Provider>,
  );
  const row = host.querySelector<HTMLAnchorElement>(
    '[data-sx-feature="growth_recordings_none"]',
  );
  expect(row?.textContent).toBe(COVERAGE_COPY.en.short.none);
  expect(row?.getAttribute("href")).toBe("/settings/call-uploads");
  // Three rows of 0 % are not drawn under it.
  expect(host.textContent).not.toContain("0%");
});
