// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const replace = vi.hoisted(() => vi.fn());
vi.mock("./shell/app-router", () => ({ useAppRouter: () => ({ replace }) }));
vi.mock("./calls/loading", () => ({ default: () => <p>Calls</p> }));

import { CallsMoved } from "./calls-moved";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("leads an old address to today's page with all that was asked of it", async () => {
  window.history.replaceState(null, "", "/calls?day=today#old-calls");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<CallsMoved />));
  expect(replace).toHaveBeenCalledWith("/analysis/calls?day=today#old-calls");
  await act(async () => root.unmount());
});
