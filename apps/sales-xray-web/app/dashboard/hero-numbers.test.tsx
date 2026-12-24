import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Effort, SideEffort } from "../performance/performance-client";
import { indiaToday, shiftDay } from "./home-day";
import { FloorHero } from "./team-floor";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const side = (extra: Partial<SideEffort> = {}): SideEffort => ({
  attempted: 0,
  connected: 0,
  talk_seconds: 0,
  leads_attempted: 0,
  reached: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  worked_interested: 0,
  backlog: 0,
  eligible: 0,
  first_call_minutes: null,
  late: 0,
  missed_calls: 0,
  not_called_back: 0,
  ...extra,
});
// Fictional: 20 calls, 9 connected, 3 whose outcome the phone never said.
const effort: Effort = {
  days: 1,
  start: "",
  end: "",
  team: true,
  sellers: [],
  inbound: side({ attempted: 20, connected: 9, unknown: 3 }),
  cold: side(),
  missing_recordings: 0,
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const numbers = async (past: string | null) => {
  await act(async () =>
    root.render(<FloorHero effort={effort} side="inbound" past={past} />),
  );
  return Array.from(host.querySelectorAll("a"), (number) => [
    number.textContent,
    number.getAttribute("href"),
  ]);
};

it("opens the calls each number under the ring counts", async () => {
  const day = "/analysis/calls?day=today&team=1&side=inbound&outcome=";
  expect(await numbers(null)).toEqual([
    ["Connected9", `${day}connected`],
    ["Not connected8", `${day}not_connected`],
    ["Unknown3", `${day}unknown`],
  ]);
});

it("keeps an older day's numbers as numbers: Calls has no list of that day", async () => {
  expect(await numbers(shiftDay(indiaToday(), -4))).toEqual([
    ["Connected9", null],
    ["Not connected8", null],
    ["Unknown3", null],
  ]);
});
