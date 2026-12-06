// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { ReportsPreview } from "./reports-preview";
import { NoticeCenter } from "../../notice-center";

// The fixture must never fall through to any production reader.
vi.mock("../../dashboard/dashboard-data", () => ({
  readCallSummary: vi.fn(() => {
    throw Error("Unexpected API read");
  }),
}));
vi.mock("../../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../../leads/leads-client")>()),
  readPerformance: vi.fn(() => {
    throw Error("Unexpected API read");
  }),
}));
vi.mock("../../leads/pipeline/pipeline-client", () => ({
  readPipelineReport: vi.fn(() => {
    throw Error("Unexpected API read");
  }),
}));
vi.mock("../../leads/whatsapp-client", () => ({
  waCall: vi.fn(() => {
    throw Error("Unexpected API read");
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("failed=1"),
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

it("recovers Results by clicking the real NoticeCenter action after it folds, without an API", async () => {
  vi.useFakeTimers();
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected fetch"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <ReportsPreview />
          <NoticeCenter />
        </StrictMode>,
      ),
    );
    expect(host.textContent).toContain("The report couldn't load.");
    expect(host.textContent).toContain("41 leads in 30 days");
    expect(host.textContent).not.toContain("19 reports ready");
    const retry = () =>
      [...document.body.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Try again"),
      );
    expect(retry()).toBeDefined();
    await act(async () => vi.advanceTimersByTimeAsync(8500));
    expect(retry()).toBeDefined();
    expect(
      document.body.querySelector('button[aria-expanded="false"]')?.textContent,
    ).toContain("Some reports didn't load");
    await act(async () => retry()!.click());
    expect(host.textContent).toContain("19 reports ready");
    expect(host.textContent).not.toContain("couldn't load");
    expect(document.body.textContent).not.toContain("Some reports didn't load");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    fetch.mockRestore();
    vi.useRealTimers();
  }
});
