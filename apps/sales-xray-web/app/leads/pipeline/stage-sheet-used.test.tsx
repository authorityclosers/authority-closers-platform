// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../notice-center", () => ({ notify: () => undefined }));
vi.mock("../../telemetry", () => ({
  track: () => undefined,
  waitBand: () => "unknown",
}));
vi.mock("../lead-moves", async (original) => ({
  ...(await original<typeof import("../lead-moves")>()),
  noteLeadMoved: vi.fn(),
}));

import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../../workspace-access";
import { noteStageUsed, usedMost } from "../used-stages";
import type { MoveOption } from "./pipeline-client";
import { StageSheet } from "./stage-sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// SX-KAVITA-1222 (Dipak, 22 Dec 2026): "Finding stages takes too long". A
// fictional company's stages, in its own order, from Not Connected.
const option = (
  step: string,
  label: string,
  kind: string,
  group: MoveOption["group"],
  needs: MoveOption["needs"] = [],
): MoveOption => ({
  step,
  label,
  kind,
  group,
  action: group === "active" ? "move" : "close",
  needs,
  asks: group === "active" ? ["note"] : ["confirm", "note"],
  reasons: [],
});
const MOVES: MoveOption[] = [
  option("new", "Fresh Enquiry", "new", "active"),
  option("open_leads", "Open Leads", "follow_up", "active", ["next_action"]),
  option("keen", "Keen", "interested", "active", ["next_action"]),
  option("meeting_done", "Meeting Done", "interested", "active"),
  option("demo_given", "Demo Given", "interested", "active"),
  option("won", "Won", "won", "won", ["amount"]),
  option("lost", "Closed", "lost", "lost", ["reason"]),
];
const LEAD = {
  lead_id: "00000000-0000-4000-9000-000000000001",
  revision: 3,
  name: "Asha Fictional",
  stage_label: "Not Connected",
};
const ACCOUNT = "00000000-0000-4000-8000-00000000000a";
const PERSON = "00000000-0000-4000-8000-00000000000b";
const access: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: { personId: PERSON, tenantId: ACCOUNT, sessionId: "s" },
  retry: () => undefined,
};
const ME = `${ACCOUNT}:${PERSON}`;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.localStorage.clear();
  Element.prototype.scrollIntoView = () => undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = () =>
  act(() =>
    root.render(
      <WorkspaceAccessContext.Provider value={access}>
        <StageSheet
          open
          lead={LEAD}
          moves={MOVES}
          onClose={() => {}}
          onMoved={() => {}}
        />
      </WorkspaceAccessContext.Provider>,
    ),
  );
const section = (name: string) =>
  document.querySelector<HTMLElement>(`section[aria-label="${name}"]`);
const labels = (part: HTMLElement | null) =>
  Array.from(part?.querySelectorAll("li button") ?? []).map(
    (node) => node.querySelector("span")?.textContent,
  );

it("shows no Used most until this seller has moved leads", () => {
  render();
  expect(section("Used most")).toBeNull();
  expect(labels(section("Open stages"))).toEqual([
    "Fresh Enquiry",
    "Open Leads",
    "Keen",
    "Meeting Done",
    "Demo Given",
  ]);
});

it("puts this seller's most used stages on top, the full list unchanged", () => {
  noteStageUsed(ME, "demo_given", "interested");
  noteStageUsed(ME, "keen", "interested");
  noteStageUsed(ME, "demo_given", "interested");
  noteStageUsed(ME, "lost", "lost");
  render();
  const sections = Array.from(document.querySelectorAll("section")).map(
    (node) => node.getAttribute("aria-label"),
  );
  expect(sections).toEqual(["Used most", "Open stages", "Close the lead"]);
  expect(labels(section("Used most"))).toEqual(["Demo Given", "Keen"]);
  // The pipeline's own order below, every stage still there.
  expect(labels(section("Open stages"))).toEqual([
    "Fresh Enquiry",
    "Open Leads",
    "Keen",
    "Meeting Done",
    "Demo Given",
  ]);
  expect(labels(section("Close the lead"))).toEqual(["Won", "Closed"]);
});

it("asks under the tile tapped, and counts the move once it is made", async () => {
  noteStageUsed(ME, "keen", "interested");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ lead: { lead_id: LEAD.lead_id } })),
  );
  render();
  const top = section("Used most")!;
  act(() => top.querySelector<HTMLButtonElement>("li button")!.click());
  // Keen asks when to follow up: right under the tapped tile, once.
  expect(top.textContent).toContain("Next follow-up");
  expect(section("Open stages")!.textContent).not.toContain("Next follow-up");
  // Both copies say it is the one picked.
  expect(
    document.querySelectorAll('li button[aria-pressed="true"]'),
  ).toHaveLength(2);
  const button = (text: string) =>
    Array.from(document.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === text,
    );
  act(() => button("Next week")!.click());
  await act(async () => button("Move to Keen")!.click());
  const sent = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => String(url).endsWith("/stage"));
  expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ step: "keen" });
  // The move counts: Keen twice now, so it stays ahead of a stage used once.
  noteStageUsed(ME, "demo_given", "interested");
  expect(usedMost(ME, MOVES).map((item) => item.step)).toEqual([
    "keen",
    "demo_given",
  ]);
});
