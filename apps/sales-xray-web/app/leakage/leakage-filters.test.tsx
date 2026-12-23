// @vitest-environment happy-dom
/**
 * The report's filters and Back, with the browser's own history and a real open
 * sheet: one choice is never one more step back, and Back never undoes it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  desk: vi.fn(),
  tenant: "company",
  moved: new Set<() => void>(),
}));
// As the app's router does: the address's part after "?" follows every change.
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  const follow = (tell: () => void) => {
    calls.moved.add(tell);
    window.addEventListener("popstate", tell);
    return () => {
      calls.moved.delete(tell);
      window.removeEventListener("popstate", tell);
    };
  };
  return {
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
    usePathname: () => "/reports/leakage",
    useSearchParams: () => {
      const search = useSyncExternalStore(
        follow,
        () => window.location.search,
        () => "",
      );
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});
vi.mock("../ui/late", () => ({
  late: () =>
    Object.assign(
      function Part({ person }: { person?: string }) {
        return person ? <div data-person={person} /> : null;
      },
      { load: async () => undefined },
    ),
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { personId: "p", sessionId: "s", tenantId: calls.tenant },
    workspaces: [
      { tenant_id: calls.tenant, kind: "organisation", role: "manager" },
    ],
  }),
}));
vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  deskRequest: (path: string) => calls.desk(path),
}));

import {
  cameFromTheApp,
  resetStepsForTests,
  STEP_KEY,
} from "../shell/step-back";
import { OVERLAY_DEPTH_KEY, resetBackCloseForTests } from "../ui/back-close";
import { LeakageRoute } from "./leakage-page";
import { withAmounts } from "./leakage-page-fixture";
import { LEAKAGE_CHANGED } from "./leakage-settings-client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let round = 0;

beforeEach(() => {
  round += 1;
  resetStepsForTests();
  // Another company each time: what one read keeps is not the next one's.
  calls.tenant = `company-${round}`;
  calls.desk.mockReset();
  calls.desk.mockResolvedValue(withAmounts);
  const replace = window.history.replaceState.bind(window.history);
  vi.spyOn(window.history, "replaceState").mockImplementation((...args) => {
    replace(...args);
    calls.moved.forEach((tell) => tell());
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.replaceChildren();
  resetBackCloseForTests();
  vi.restoreAllMocks();
});

const settle = () =>
  act(async () => new Promise((done) => setTimeout(done, 20)));
const open = async (address: string) => {
  window.history.pushState(null, "", "/reports");
  window.history.pushState(null, "", address);
  await act(async () => root.render(<LeakageRoute />));
  await settle();
};
const named = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.getAttribute("aria-label") === name,
  )!;
const course = (words: string) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="radiogroup"][aria-label="Course"] [role="radio"]',
    ),
  ].find((item) => item.textContent!.startsWith(words))!;
const depth = () =>
  (window.history.state as Record<string, number> | null)?.[
    OVERLAY_DEPTH_KEY
  ] ?? 0;
const back = async () => {
  await act(async () => window.history.back());
  await settle();
};
const address = () => window.location.pathname + window.location.search;

it("keeps what was chosen in the sheet when Back closes it, and one more Back leaves", async () => {
  await open("/reports/leakage");
  await act(async () => named("Course and source").click());
  await settle();
  expect(depth()).toBe(1);
  await act(async () => course("Spoken English").click());
  await settle();
  // Its numbers are read at once, while the sheet stays open.
  expect(calls.desk).toHaveBeenLastCalledWith("/leakage?course=A");
  expect(course("Spoken English").getAttribute("aria-checked")).toBe("true");
  expect(depth()).toBe(1);

  await back();
  expect(depth()).toBe(0);
  expect(address()).toBe("/reports/leakage?course=A");
  expect(named("Course and source, 1 chosen")).toBeDefined();
  expect(calls.desk).toHaveBeenCalledTimes(2);

  await back();
  expect(address()).toBe("/reports");
});

it("writes the choice once a sheet is closed by hand, with no step back too many", async () => {
  await open("/reports/leakage?period=month");
  await act(async () => named("Course and source").click());
  await settle();
  await act(async () => course("Interview coaching").click());
  await act(async () => named("Close").click());
  await settle();
  expect(depth()).toBe(0);
  expect(address()).toBe("/reports/leakage?period=month&course=B");
  await back();
  expect(address()).toBe("/reports");
});

it("shows everyone's report in a company that doesn't have the salesperson", async () => {
  calls.desk.mockImplementation(async (path: string) => {
    if (path.includes("person="))
      throw Object.assign(new Error("nobody"), { status: 404 });
    return withAmounts;
  });
  await open("/reports/leakage?period=month&person=p-9&course=A&seller=1");
  await settle();
  expect(calls.desk).toHaveBeenLastCalledWith("/leakage?period=month");
  expect(host.querySelector("[data-person]")).toBeNull();
  expect(host.querySelector("[data-didnt-load]")).toBeNull();
  expect(host.textContent).toContain("Everyone");
  expect(address()).toBe("/reports/leakage?period=month");
});

/** A link inside the report: another page on the same address. */
const follow = async (to: string) => {
  await act(async () => {
    window.history.pushState(null, "", to);
    calls.moved.forEach((tell) => tell());
  });
  await settle();
};

it("counts a reason and a person as steps where the browser can't list its history", async () => {
  expect("navigation" in window).toBe(false);
  await open("/reports/leakage?period=month");
  // The visit began here: Back in the bar goes up, not out of the app.
  expect(cameFromTheApp()).toBe(false);
  const first = window.history.state[STEP_KEY];

  await follow("/reports/leakage?period=month&reason=never_called");
  expect(cameFromTheApp()).toBe(true);
  await back();
  expect(address()).toBe("/reports/leakage?period=month");
  expect(window.history.state[STEP_KEY]).toBe(first);
  expect(cameFromTheApp()).toBe(false);

  await follow("/reports/leakage?period=month&person=p-2&seller=1");
  expect(cameFromTheApp()).toBe(true);
  // Another filter on the same page is no step of its own.
  const { state } = window.history;
  window.dispatchEvent(new PopStateEvent("popstate"));
  await settle();
  expect(window.history.state).toEqual(state);
});

it("stays the same step when one person's reason becomes everyone's", async () => {
  /** "Everyone": the router puts the page on the entry it stands on. */
  const everyone = async () => {
    await act(async () =>
      window.history.replaceState(
        null,
        "",
        "/reports/leakage?reason=never_called",
      ),
    );
    await settle();
  };
  const one = "/reports/leakage?person=p-2&reason=never_called";
  await open(one);
  // Opened from a link: nothing of the app is behind it, before and after.
  expect(cameFromTheApp()).toBe(false);
  await everyone();
  expect(cameFromTheApp()).toBe(false);

  await follow("/reports/leakage");
  await follow(one);
  const step = window.history.state[STEP_KEY];
  await everyone();
  expect(window.history.state[STEP_KEY]).toBe(step);
  expect(cameFromTheApp()).toBe(true);
});

it("reads the report again wherever its rules were changed, and never shows the old one after that", async () => {
  const total = (amount: number) => ({
    ...withAmounts,
    headline: { ...withAmounts.headline, amount },
  });
  calls.desk.mockResolvedValue(total(640000));
  await open("/reports/leakage");
  expect(host.textContent).toContain("6.4 L");

  // On one salesperson's page, with the whole report one step behind it.
  await follow("/reports/leakage?person=p-2&seller=1");
  expect(calls.desk).toHaveBeenLastCalledWith("/leakage?person=p-2");
  const before = calls.desk.mock.calls.length;
  calls.desk.mockResolvedValue(total(910000));
  await act(async () => window.dispatchEvent(new Event(LEAKAGE_CHANGED)));
  await settle();
  expect(calls.desk).toHaveBeenCalledTimes(before + 1);
  expect(calls.desk).toHaveBeenLastCalledWith("/leakage?person=p-2");
  expect(host.querySelector('[data-person="p-2"]')).not.toBeNull();

  let answer: (value: unknown) => void = () => {};
  calls.desk.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await back();
  expect(calls.desk).toHaveBeenLastCalledWith("/leakage");
  expect(host.textContent).not.toContain("6.4 L");
  await act(async () => answer(total(910000)));
  expect(host.textContent).toContain("9.1 L");
});

it("keeps the report on the screen while it is read again by the new rules", async () => {
  await open("/reports/leakage");
  let answer: (value: unknown) => void = () => {};
  calls.desk.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await act(async () => window.dispatchEvent(new Event(LEAKAGE_CHANGED)));
  await settle();
  expect(host.textContent).toContain("6.4 L");
  await act(async () =>
    answer({
      ...withAmounts,
      headline: { ...withAmounts.headline, amount: 910000 },
    }),
  );
  expect(host.textContent).toContain("9.1 L");
});
