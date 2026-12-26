// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readCallSummary } from "../dashboard/dashboard-data";
import { readPerformance, REPORT_WAIT_MS } from "../leads/leads-client";
import { readPipelineReport } from "../leads/pipeline/pipeline-client";
import { waCall } from "../leads/whatsapp-client";
import { dismissNotice, notify } from "../notice-center";
import { setKeptStoreForTests } from "../shell/kept-data";
import { WorkspaceAccessContext } from "../workspace-access";
import { REPORTS_FIXTURE } from "./reports-fixture";
import { ReportsHub, useReportsData } from "./reports-hub";
import { REPORT_READ_TIMEOUT_MS } from "./report-read";

vi.mock("../dashboard/dashboard-data", () => ({ readCallSummary: vi.fn() }));
vi.mock("../leads/leads-client", () => ({
  readPerformance: vi.fn(),
  REPORT_WAIT_MS: 60_000,
}));
vi.mock("../leads/pipeline/pipeline-client", () => ({
  readPipelineReport: vi.fn(),
}));
vi.mock("../leads/whatsapp-client", () => ({ waCall: vi.fn() }));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
function LiveHub({ manager = true }: { manager?: boolean }) {
  return <ReportsHub manager={manager} data={useReportsData(manager)} />;
}

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/reports");
  vi.mocked(readCallSummary).mockResolvedValue(REPORTS_FIXTURE.calls!);
  vi.mocked(readPipelineReport).mockResolvedValue(REPORTS_FIXTURE.pipeline!);
  vi.mocked(readPerformance).mockResolvedValue(REPORTS_FIXTURE.performance!);
  vi.mocked(waCall).mockResolvedValue(REPORTS_FIXTURE.sla!);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("keeps successful categories when one read fails, then recovers through the corner action", async () => {
  vi.mocked(readPipelineReport).mockRejectedValue(
    new TypeError("Failed to fetch"),
  );
  await act(async () => root.render(<LiveHub />));
  expect(readPipelineReport).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("19 reports");
  expect(host.textContent).toContain("6 won");
  expect(host.textContent).toContain("The report couldn't load.");
  expect(host.textContent).not.toContain("Stage by stage, once leads come in");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  vi.mocked(readPipelineReport).mockResolvedValue(REPORTS_FIXTURE.pipeline!);
  const action = vi.mocked(notify).mock.calls.at(-1)![0].action!;
  expect(action.label).toBe("Try again");
  await act(async () => action.run());
  expect(host.textContent).toContain("41 leads in 30 days");
  expect(host.textContent).not.toContain("couldn't load");
  expect(dismissNotice).toHaveBeenCalledWith("reports-read");
});

it("never describes failed reads as an empty account or all clear", async () => {
  const error = Object.assign(new Error("private server detail"), {
    status: 403,
  });
  vi.mocked(readCallSummary).mockRejectedValue(error);
  vi.mocked(readPipelineReport).mockRejectedValue(error);
  await act(async () => root.render(<LiveHub manager={false} />));
  expect(readCallSummary).toHaveBeenCalledTimes(1);
  expect(readPipelineReport).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("don't have access");
  expect(host.textContent).toContain("Some reports are unavailable");
  expect(host.textContent).not.toContain("Nothing needs you");
  expect(host.textContent).not.toContain(
    "Analyse a call to get your first report",
  );
  expect(host.textContent).not.toContain("private server detail");
  expect(readPerformance).not.toHaveBeenCalled();
  expect(waCall).not.toHaveBeenCalled();
});

it("offers sign-in for an expired session without an automatic auth retry", async () => {
  vi.mocked(readCallSummary).mockRejectedValue(
    Object.assign(new Error("expired"), { status: 401 }),
  );
  await act(async () => root.render(<LiveHub manager={false} />));
  expect(readCallSummary).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Sign in again to see your reports.");
  expect(vi.mocked(notify).mock.calls.at(-1)![0].action).toMatchObject({
    label: "Sign in",
    href: "/login?next=%2Freports",
  });
});

it("ends endless loading and exposes retry after two deadlines", async () => {
  vi.useFakeTimers();
  vi.mocked(readCallSummary).mockImplementation(
    () => new Promise(() => undefined),
  );
  await act(async () => root.render(<LiveHub manager={false} />));
  await act(async () =>
    vi.advanceTimersByTimeAsync(REPORT_READ_TIMEOUT_MS * 2),
  );
  expect(readCallSummary).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("The report couldn't load.");
  expect(host.textContent).not.toContain("Nothing needs you");
  expect(vi.mocked(notify).mock.calls.at(-1)![0].action?.label).toBe(
    "Try again",
  );
});

it("waits for a big team's period reports instead of giving up on them", async () => {
  vi.useFakeTimers();
  vi.mocked(readPipelineReport).mockImplementation(
    () =>
      new Promise((resolve) =>
        setTimeout(
          () => resolve(REPORTS_FIXTURE.pipeline!),
          REPORT_WAIT_MS - 10_000,
        ),
      ),
  );
  await act(async () => root.render(<LiveHub />));
  await act(async () =>
    vi.advanceTimersByTimeAsync(REPORT_READ_TIMEOUT_MS * 3),
  );
  expect(notify).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(REPORT_WAIT_MS));
  expect(host.textContent).toContain("41 leads in 30 days");
  expect(readPipelineReport).toHaveBeenCalledTimes(1);
  expect(notify).not.toHaveBeenCalled();
});

it("drops team facts and ignores late answers after the role changes", async () => {
  let answer!: (value: NonNullable<typeof REPORTS_FIXTURE.performance>) => void;
  vi.mocked(readPerformance).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  await act(async () => root.render(<LiveHub />));
  await act(async () => root.render(<LiveHub manager={false} />));
  await act(async () => answer(REPORTS_FIXTURE.performance!));
  expect(host.textContent).not.toContain("6 won");
  expect(host.textContent).not.toContain("Insights");
  expect(host.textContent).toContain("19 reports");
});

it("marks which cards are from before and from when, with Try again on the page", async () => {
  setKeptStoreForTests({
    all: async () => [],
    put: async () => undefined,
    drop: async () => undefined,
    clear: async () => undefined,
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T18:40:00+05:30"));
  const show = () =>
    act(async () =>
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
          <LiveHub />
        </WorkspaceAccessContext.Provider>,
      ),
    );
  const row = (words: string) =>
    [...host.querySelectorAll("a")].find((item) =>
      item.textContent?.includes(words),
    )?.textContent;
  try {
    await show();
    expect(host.textContent).not.toContain("From ");
    await act(async () => root.render(null));
    vi.mocked(notify).mockClear();
    vi.setSystemTime(new Date("2026-12-22T09:00:00+05:30"));
    vi.mocked(readPipelineReport).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    await show();
    const ANALYTICS = "41 leads in 30 days";
    expect(row(ANALYTICS)).toContain("From yesterday, 6:40\u00a0pm");
    // What it counts under "What stands out" says so too.
    expect(row("lost")).toContain("From yesterday, 6:40\u00a0pm");
    // The others came: no mark on them.
    expect(row("19 reports")).not.toContain("From ");
    expect(row("6 won")).not.toContain("From ");
    expect(host.textContent).toContain("Some new numbers didn't load");
    expect(host.textContent).toContain(
      "The ones marked with a time are from before.",
    );
    // Said on the page, so no second notice says it in the corner.
    expect(notify).not.toHaveBeenCalled();
    vi.mocked(readPipelineReport).mockResolvedValue({
      ...REPORTS_FIXTURE.pipeline!,
      total: 52,
    });
    const again = [...host.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Try again"),
    )!;
    await act(async () => again.click());
    expect(row("52 leads in 30 days")).not.toContain("From ");
    expect(host.textContent).not.toContain("didn't load");
  } finally {
    setKeptStoreForTests(null);
  }
});
