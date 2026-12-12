// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ReportLibraryPreview } from "./preview";
import { NoticeCenter } from "../../notice-center";
import { forgetReports } from "../../report-library/report-rows";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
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
vi.mock("../../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("../../capture-setup/recording-check", () => ({
  RecordingLine: () => null,
}));
vi.mock("../../capture-guard/recording-health-card", () => ({
  RecordingHealthCard: () => null,
}));
vi.mock("../../calls/old-calls/old-calls-card", () => ({
  OldCallsCard: () => null,
}));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps four real library rows while the rendered notice retries and recovers to six without API reads", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
  forgetReports();
  window.history.replaceState(
    null,
    "",
    "/review-fixture/report-library?state=failed",
  );
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected network read"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <ReportLibraryPreview />
          <NoticeCenter />
        </StrictMode>,
      ),
    );
    const rows = () => host.querySelectorAll("[data-report-card]");
    expect(window.location.pathname).toBe("/review-fixture/report-library");
    expect(rows()).toHaveLength(4);
    // The fixture's page fails as a network error, so the page says why
    // where the list is (e00b8b1e, owner 12 Dec 2026).
    expect(host.textContent).toContain(
      "Some calls couldn't load. You're offline; these are from your last visit.",
    );
    const button = (label: string) =>
      [...document.body.querySelectorAll("button")].find(
        (item) => item.textContent?.trim() === label,
      );
    if (!button("Try again"))
      await act(async () => button("Some calls didn't load")!.click());
    await act(async () => button("Try again")!.click());
    expect(rows()).toHaveLength(4);
    expect(host.textContent).toContain("Loading older calls…");
    await act(async () =>
      window.dispatchEvent(new Event("sx:fixture-library-release")),
    );
    expect(rows()).toHaveLength(6);
    expect(host.textContent).not.toContain("Loading older calls…");
    expect(document.body.textContent).not.toContain("Some calls didn't load");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    forgetReports();
    fetch.mockRestore();
    vi.useRealTimers();
  }
});
