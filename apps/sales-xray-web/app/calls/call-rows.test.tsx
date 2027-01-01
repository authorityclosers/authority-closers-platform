// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../shell/app-router", () => ({
  useAppRouter: () => ({ push: () => undefined }),
}));
const toolsLoaded = vi.hoisted(() => vi.fn());
vi.mock("../leads/auto-capture-state", () => {
  toolsLoaded();
  return { AutoCaptureState: () => <small>No recording</small> };
});

import type { ActivityItem, LeadEvent } from "../leads/leads-client";
import { CallRows, rowFromActivity } from "./call-rows";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const call = (report: ActivityItem["report"]): ActivityItem => ({
  event_id: "e1",
  lead_id: "lead-1",
  lead_name: "Neha Shah",
  stage_label: "Interested",
  report,
  event: {
    kind: "call",
    at: "2026-10-27T09:30:00Z",
    actor_name: "Meera Fictional",
    duration_seconds: 194,
    connected: true,
    direction: "outgoing",
    via: "phone",
    submission_id: null,
  } as LeadEvent,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const draw = (report: ActivityItem["report"], states: boolean) =>
  act(() =>
    root.render(
      <CallRows
        rows={[rowFromActivity(call(report), null)]}
        now={new Date("2026-10-27T10:00:00Z")}
        label="Your calls"
        states={states}
      />,
    ),
  );
const said = () => container.textContent?.match(/No recording/g)?.length ?? 0;

it("says once that a call has no recording", async () => {
  draw({ id: null, state: "no_recording", eta_s: null }, true);
  await act(() => vi.dynamicImportSettled());
  expect(toolsLoaded).not.toHaveBeenCalled();
  expect(said()).toBe(1);
});

it("keeps the recording's own line where no chip says it", async () => {
  draw(null, true);
  await act(() => vi.dynamicImportSettled());
  expect(toolsLoaded).toHaveBeenCalledTimes(1);
  expect(said()).toBe(1);
  draw({ id: null, state: "no_recording", eta_s: null }, false);
  expect(said()).toBe(1);
});
