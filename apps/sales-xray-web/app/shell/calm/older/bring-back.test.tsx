// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import type { LeadRow } from "../../../leads/leads-client";
import { resetBackCloseForTests } from "../../../ui/back-close";
import { useBringBack } from "./bring-back";

const calls = vi.hoisted(() => ({ bringBack: vi.fn(), olderChanged: vi.fn() }));
vi.mock("./older-client", async (original) => ({
  ...(await original<typeof import("./older-client")>()),
  ...calls,
}));
vi.mock("../../../notice-center", () => ({ notify: vi.fn() }));
vi.mock("../../../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../../../leads/leads-client")>()),
  readTeam: async () => ({
    reps: [{ person_id: "choice", name: "Priya Example" }],
  }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const lead = {
  lead_id: "active",
  revision: 2,
  owner_person_id: "current",
} as LeadRow;
const left = { ...lead, lead_id: "left", owner_left: true };
const unowned = { ...lead, lead_id: "no-person", owner_person_id: null };

function Start({ rows }: { rows: LeadRow[] }) {
  const action = useBringBack(() => undefined);
  return (
    <>
      <button type="button" onClick={() => action.start(rows)}>
        Start test
      </button>
      {action.picker}
    </>
  );
}

const host = document.createElement("div");
document.body.append(host);
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root.unmount());
  resetBackCloseForTests();
  vi.clearAllMocks();
});

async function start(rows: LeadRow[]) {
  root = createRoot(host);
  await act(async () => root.render(<Start rows={rows} />));
  await act(async () => host.querySelector("button")?.click());
}

it("schedules for the current owner without asking for someone else", async () => {
  await start([lead]);
  expect(calls.bringBack).toHaveBeenCalledExactlyOnceWith(lead, undefined);
  expect(document.querySelector("dialog[open]")).toBeNull();
});

it("waits for an explicit salesperson before changing any selected lead", async () => {
  await start([lead, left, unowned]);
  const dialog = document.querySelector("dialog[open]");
  expect(dialog?.textContent).toContain("Who should call?");
  expect(calls.bringBack).not.toHaveBeenCalled();
  const select = dialog!.querySelector("select")!;
  const confirm = Array.from(dialog!.querySelectorAll("button")).find(
    (button) => button.textContent === "Bring back",
  )!;
  expect(confirm.disabled).toBe(true);
  await act(async () => {
    select.value = "choice";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => confirm.click());
  expect(calls.bringBack.mock.calls).toEqual([
    [lead, undefined],
    [left, "choice"],
    [unowned, "choice"],
  ]);
});
