import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ScopedSavedReport } from "../../../report-preload";
import { setKeptStoreForTests } from "../../../shell/kept-data";
import { WorkspaceAccessContext } from "../../../workspace-access";

const asked = vi.hoisted(() => [] as ((value: unknown) => void)[]);
vi.mock("../../../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("../../../notice-center", () => ({ notify: vi.fn() }));
vi.mock("../../../report-preload", () => ({
  preloadSavedReport: () =>
    new Promise((resolve) => {
      asked.push(resolve);
    }),
}));
vi.mock("../../../acquisition-studio", () => ({
  AcquisitionStudio: ({
    initialSavedReport,
  }: {
    initialSavedReport?: ScopedSavedReport;
  }) => (
    <div data-full-report="">
      {initialSavedReport?.value.result?.report?.summary ?? "didn't load"}
    </div>
  ),
}));

import { SavedReportPage } from "./saved-report";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const settle = () =>
  act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const show = async (confirmed: boolean) => {
  await act(async () => {
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          confirmed,
          context: {
            personId: "fictional-person",
            sessionId: "fictional-session",
            tenantId: "fictional-workspace",
          },
          retry: () => {},
        }}
      >
        <SavedReportPage callId="fictional-call" />
      </WorkspaceAccessContext.Provider>,
    );
  });
  await settle();
};
const ready = (summary: string) => ({
  state: "ready",
  submission: { id: "fictional-call", recordingId: "fictional-recording" },
  progress: { has_report: true },
  result: {
    recordingId: "fictional-recording",
    transcript: { segments: [] },
    report: { summary },
  },
});
const land = async (value: unknown) => {
  await act(async () => asked.at(-1)!(value));
  await settle();
};
const report = () => host.querySelector("[data-full-report]")?.textContent;
const close = () => act(async () => root.render(null));

beforeEach(async () => {
  asked.length = 0;
  setKeptStoreForTests({
    all: async () => [],
    put: async () => undefined,
    drop: async () => undefined,
    clear: async () => undefined,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // Opened once before.
  await show(true);
  await land(ready("As it was"));
  expect(report()).toBe("As it was");
  await close();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setKeptStoreForTests(null);
});

it("opens a report from before only once the server has said who is here", async () => {
  await show(false);
  expect(report()).toBeUndefined();
  expect(host.querySelector("[data-report-ghost]")).not.toBeNull();
  // It is asked for beside that check, not after it.
  expect(asked).toHaveLength(2);
  await show(true);
  expect(report()).toBe("As it was");
});

it("shows the answer that comes while the kept one waits, the same or not", async () => {
  await show(false);
  await land(ready("As it was"));
  expect(report()).toBe("As it was");
  await show(true);
  expect(report()).toBe("As it was");
  await close();
  await show(false);
  await land(ready("Written again"));
  expect(report()).toBe("Written again");
  await show(true);
  expect(report()).toBe("Written again");
});
