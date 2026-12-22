import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./calls/loading", () => ({ default: () => <p>Calls</p> }));

import AnalysisPage from "./analysis/page";
import CallsPage from "./calls/page";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const router = { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() };
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
  vi.clearAllMocks();
});

it.each([
  ["/calls", CallsPage, "?view=calls"],
  ["/analysis", AnalysisPage, "?status=attention"],
  ["/analysis", AnalysisPage, ""],
] as const)(
  "%s leads to today\u2019s Calls, with what was asked of it (%#)",
  async (path, Page, search) => {
    window.history.replaceState(null, "", path + search);
    await act(async () =>
      root.render(
        <AppRouterContext value={router as never}>
          <Page />
        </AppRouterContext>,
      ),
    );
    expect(host.textContent).toBe("Calls");
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(`/analysis/calls${search}`);
    expect(router.push).not.toHaveBeenCalled();
  },
);
