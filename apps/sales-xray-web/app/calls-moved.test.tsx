// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ContextType } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("./calls/loading", () => ({ default: () => <p>Calls</p> }));

import AnalysisPage from "./analysis/page";
import CallsPage from "./calls/page";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const pages = [
  ["/calls", CallsPage, "?view=calls"],
  ["/analysis", AnalysisPage, "?status=attention"],
  ["/analysis", AnalysisPage, ""],
] as const;

it.each(pages)(
  "%s leads to today\u2019s Calls with what was asked (%#)",
  async (path, Page, search) => {
    window.history.replaceState(null, "", path + search);
    const replace = vi.fn();
    render(
      <AppRouterContext.Provider
        value={{ replace } as unknown as ContextType<typeof AppRouterContext>}
      >
        <Page />
      </AppRouterContext.Provider>,
    );
    await waitFor(() => expect(replace).toHaveBeenCalledTimes(1));
    expect(replace).toHaveBeenCalledWith(`/analysis/calls${search}`);
  },
);
