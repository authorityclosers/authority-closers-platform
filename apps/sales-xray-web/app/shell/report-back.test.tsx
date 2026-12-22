import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AcquisitionShell } from "../acquisition-shell";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const router = { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() };
const REPORT = "/analysis/calls/11111111-1111-4111-8111-111111111111";
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (path: string) =>
  act(async () =>
    root.render(
      <AppRouterContext value={router as never}>
        <PathnameContext value={path}>
          <AcquisitionShell authenticated active="calls">
            <p>Page</p>
          </AcquisitionShell>
        </PathnameContext>
      </AppRouterContext>,
    ),
  );
const back = () =>
  act(async () => {
    host
      .querySelector('[data-sx-feature="report_back_to_calls"]')
      ?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
      );
  });

// 22 Dec 2026: Back from a report opened on Home put Calls on top of it, so
// the phone's own Back went into the report again.
it("gives a report's place to Calls when it was opened from elsewhere", async () => {
  await show("/dashboard");
  await show(REPORT);
  await back();
  expect(router.replace.mock.calls).toEqual([["/analysis/calls"]]);
  expect(router.push).not.toHaveBeenCalled();
});

it("steps back to Calls, as it was left, when the report came from there", async () => {
  const step = vi.spyOn(window.history, "back").mockReturnValue(undefined);
  await show("/analysis/calls");
  await show(REPORT);
  await back();
  expect(step).toHaveBeenCalledOnce();
  expect(router.replace).not.toHaveBeenCalled();
});
