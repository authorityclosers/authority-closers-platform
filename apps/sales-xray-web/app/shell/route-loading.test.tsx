import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const place = vi.hoisted(() => ({ pathname: "/leads" }));

vi.mock("next/navigation", () => ({
  usePathname: () => place.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import Loading from "../loading";
import { readyOutline, RouteLoading, routeLoadingKind } from "./route-loading";
import { noteAsked } from "./screen-transition";

/**
 * What the root loading screen shows, after waiting (briefly) until `settled`:
 * a page's own outline arrives with that page's code (next/dynamic).
 */
async function html(
  node: ReactElement,
  settled: (markup: string) => boolean = () => true,
): Promise<string> {
  // The frame's own reads stay pending: this is the screen before they land.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(node));
  for (let tries = 0; tries < 50 && !settled(host.innerHTML); tries++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  const markup = host.innerHTML;
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  return markup;
}

it("loads every place with its own outline, never New analysis", () => {
  expect(routeLoadingKind("/dashboard")).toBe("dashboard");
  // Growth's own outline and name, never another page's (robot 2ac64000).
  expect(routeLoadingKind("/growth")).toBe("growth");
  expect(routeLoadingKind("/ask-dipak")).toBe("ask");
  expect(routeLoadingKind("/reports")).toBe("reports");
  // Under Results, with an outline and a name of its own.
  expect(routeLoadingKind("/reports/leakage")).toBe("leakage");
  expect(routeLoadingKind("/reports/campaigns")).toBe("campaigns");
  expect(routeLoadingKind("/reports/campaigns/tracking")).toBe("tracking");
  expect(routeLoadingKind("/leads")).toBe("leads");
  expect(routeLoadingKind("/leads/")).toBe("leads");
  // The pages under Leads are not its list.
  expect(routeLoadingKind("/leads/notes")).toBe("notes");
  expect(routeLoadingKind("/leads/alerts")).toBe("alerts");
  expect(routeLoadingKind("/leads/money")).toBe("money");
  expect(routeLoadingKind("/leads/products")).toBe("products");
  expect(routeLoadingKind("/leads/money/commission")).toBe("commission");
  expect(routeLoadingKind("/leads/older")).toBe("older");
  expect(routeLoadingKind("/leads/shelf")).toBe("shelf");
  expect(routeLoadingKind("/leads/summary")).toBe("summary");
  expect(routeLoadingKind("/chats")).toBe("chats");
  expect(routeLoadingKind("/analysis/calls")).toBe("calls");
  expect(routeLoadingKind("/analysis")).toBe("calls");
  expect(routeLoadingKind("/calls")).toBe("calls");
  expect(
    routeLoadingKind("/analysis/calls/0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10"),
  ).toBe("call");
  // A report's own outline, not the list of calls.
  expect(routeLoadingKind("/analysis/sample")).toBe("call");
  expect(routeLoadingKind("/prospects")).toBe("prospects");
  expect(
    routeLoadingKind("/prospects/0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10"),
  ).toBe("prospect");
  expect(routeLoadingKind("/coaching")).toBe("coaching");
  expect(routeLoadingKind("/organisation")).toBe("organisation");
  expect(routeLoadingKind("/organisation/insights")).toBe("insights");
  expect(routeLoadingKind("/organisation/invites")).toBe("invites");
  expect(routeLoadingKind("/organisation/team")).toBe("team-day");
  expect(
    routeLoadingKind(
      "/organisation/people/0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10",
    ),
  ).toBe("person");
  expect(routeLoadingKind("/settings")).toBe("settings");
  expect(routeLoadingKind("/settings/team")).toBe("settings");
  expect(routeLoadingKind("/account")).toBe("account");
  expect(routeLoadingKind("/review")).toBe("review");
  // New analysis keeps its own outline.
  expect(routeLoadingKind("/analysis/new")).toBe("new");
  expect(routeLoadingKind("/")).toBe("new");
});

it("keeps the app frame off pages that don't have it", () => {
  expect(routeLoadingKind("/login")).toBe("plain");
  expect(routeLoadingKind("/privacy")).toBe("plain");
  expect(routeLoadingKind("/plans")).toBe("plain");
  expect(routeLoadingKind(null)).toBe("new");
});

it("draws the opened page's outline at the root while it loads", async () => {
  place.pathname = "/analysis/calls";
  const calls = await html(<Loading />);
  expect(calls).not.toContain("analyse your next call");
  expect(calls).not.toContain("Drop your call recording here");

  place.pathname = "/analysis/new";
  const studio = await html(<Loading />, (markup) =>
    markup.includes("Drop your call recording here"),
  );
  expect(studio).toContain("Drop your call recording here");

  // A report's own outline is there from the first frame, not after a fetch.
  place.pathname = "/analysis/calls/0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10";
  const report = await html(<Loading />);
  expect(report).toContain("data-report-ghost");
  expect(report).toContain("Opening your saved call");

  place.pathname = "/login";
  const plain = await html(<Loading />);
  expect(plain).toContain('aria-busy="true"');
  expect(plain).not.toContain("data-lightbox-shell");
});

it("shows a pressed place's own outline with the press, once its code is here", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  place.pathname = "/dashboard";
  const first = async (pathname: string) => {
    const host = document.createElement("div");
    const root = createRoot(host);
    // One frame, nothing waited for: what the finger sees.
    act(() => root.render(<RouteLoading pathname={pathname} />));
    const seen = host.textContent ?? "";
    await act(async () => root.unmount());
    return seen;
  };
  const own = "Drop your call recording here";
  // Not fetched yet: the shared outline holds its place, and the page's own
  // comes as soon as its code does, without React's 0.3 s.
  expect(await first("/analysis/new")).not.toContain(own);
  readyOutline("/analysis/new?from=home");
  for (let tries = 0; tries < 100; tries++) {
    if ((await first("/analysis/new")).includes(own)) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(await first("/analysis/new")).toContain(own);
  // A place without an outline of its own to fetch is left alone.
  expect(() => readyOutline("/leads")).not.toThrow();
  vi.unstubAllGlobals();
});

// Tasks, pressed from Home, opened as a list of leads first (23 Dec 2026).
it("opens a pressed view of Leads as that view, by the whole address", async () => {
  window.history.replaceState(null, "", "/dashboard");
  noteAsked("/leads?tab=tasks");
  expect(await html(<RouteLoading pathname="/leads" />)).toContain(
    'aria-label="Loading Tasks"',
  );
  noteAsked("/leads");
  expect(await html(<RouteLoading pathname="/leads" />)).toContain(
    'aria-label="Loading leads"',
  );
  // Opened by its address: the bar's own, whatever was pressed before.
  noteAsked("/leads?tab=tasks");
  window.history.replaceState(null, "", "/leads?tab=board");
  expect(await html(<RouteLoading pathname="/leads" />)).toContain(
    'aria-label="Loading Board"',
  );
  noteAsked("/leads/shelf?shelf=bin");
  expect(
    await html(<RouteLoading pathname="/leads/shelf" />, (markup) =>
      markup.includes("Bin"),
    ),
  ).toContain("Bin");
  window.history.replaceState(null, "", "/");
});
