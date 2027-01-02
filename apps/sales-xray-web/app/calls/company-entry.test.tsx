// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { HomePick } from "../dashboard/home-pick";
import { AcquisitionStudio } from "../acquisition-studio";

vi.mock("../workspace-access", async (original) => ({
  ...(await original<typeof import("../workspace-access")>()),
  useWorkspaceAccess: () => ({ authenticated: true }),
}));
vi.mock("../dashboard/dashboard-view", () => ({
  DashboardView: () => <p>Standard Home</p>,
}));
vi.mock("../dashboard/home-first", () => ({
  HomeFirst: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../dashboard/loading", () => ({ default: () => null }));
vi.mock("../shell/lightbox-shell", () => ({
  LightboxShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./company-calls", () => ({ CompanyCalls: () => <p>Company Home</p> }));
vi.mock("./company-week", () => ({ CompanyWeek: () => <p>Call list</p> }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it.each([
  ["Mozilla/5.0", "Standard Home"],
  ["SalesXrayApp/1.0", "Standard Home"],
  ["SalesXrayApp/1.0 SalesXrayCompany/1", "Company Home"],
])("picks Home for %s", async (ua, want) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(ua);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(<HomePick initial={null} />);
    await vi.dynamicImportSettled();
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(host.textContent).toBe(want);
  act(() => root.unmount());
});
it.each([true, false])(
  "opens calls instead of the standalone recording picker when deferred is %s",
  async (deferRouteSelection) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(
      "SalesXrayApp/1.0 SalesXrayCompany/1",
    );
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => {
      root.render(
        <AcquisitionStudio deferRouteSelection={deferRouteSelection} />,
      );
    });
    expect(host.textContent).toBe("Call list");
    expect(host.querySelector("input[type=file]")).toBeNull();
    act(() => root.unmount());
  },
);
