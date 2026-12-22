import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type {
  SellerEffort,
  SideEffort,
} from "../performance/performance-client";
import { SellerCards } from "./team-floor";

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

// A fictional seller with a 64-minute gap nobody set.
const seller: SellerEffort = {
  person_id: "00000000-0000-4000-8000-000000000001",
  name: "Asha Fictional",
  inbound: side({ attempted: 20, connected: 9, interested: 3, meetings: 0 }),
  cold: side(),
  breaks: [
    {
      start: "2026-12-17T05:10:00Z",
      end: "2026-12-17T06:14:00Z",
      minutes: 64,
      planned: false,
      approximate: false,
    },
  ],
  unplanned_break_minutes: 64,
  first_call_at: "2026-12-17T04:35:00Z",
  last_call_at: "2026-12-17T12:10:00Z",
  tasks_late: 0,
  missing_recordings: 0,
};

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
  vi.unstubAllGlobals();
});

async function show(desk: boolean, onOpen = vi.fn()) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query.includes("min-width") ? desk : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  await act(async () =>
    root.render(
      <SellerCards sellers={[seller]} label="Each seller" onOpen={onOpen} />,
    ),
  );
  return onOpen;
}
const card = () => host.querySelector<HTMLAnchorElement>('a[href="/growth"]')!;

it("puts what the calls led to at the right end of a phone's card", async () => {
  const onOpen = await show(false);
  const wins = [...card().querySelectorAll("small")].filter((node) =>
    ["Interested", "Meetings"].includes(node.textContent ?? ""),
  );
  expect(wins.map((node) => node.parentElement!.textContent)).toEqual([
    "3Interested",
    "0Meetings",
  ]);
  // No meetings yet reads quieter than a number.
  expect(
    wins.map((node) => node.parentElement!.hasAttribute("data-zero")),
  ).toEqual([false, true]);
  // "Longest" is said to a screen reader; the card shows "gap 1 h 4 min".
  const gap = card().querySelector("[data-gap]")!;
  expect(gap.textContent).toBe("Longest gap 1 h 4 min");
  expect(gap.querySelector("span")!.textContent).toBe("Longest ");
  // On Growth the card opens the seller's day here.
  await act(async () => card().click());
  expect(onOpen).toHaveBeenCalledWith(seller.person_id);
});

it("leaves the computer's card as it is", async () => {
  await show(true);
  expect(card().textContent).not.toContain("Meetings");
  const gap = card().querySelector("[data-gap]")!;
  expect(gap.textContent).toBe("Longest gap 1 h 4 min");
  expect(gap.children).toHaveLength(0);
  expect(card().querySelector("strong")!.children).toHaveLength(0);
});

it("says No calls on a day that is over, and No calls yet today", async () => {
  await show(false);
  const none = {
    ...seller,
    last_call_at: null,
    inbound: { ...seller.inbound, attempted: 0, connected: 0 },
    breaks: [],
  };
  const words = async (past: boolean) => {
    await act(async () =>
      root.render(
        <SellerCards
          sellers={[none]}
          label="Each seller"
          past={past}
          onOpen={vi.fn()}
        />,
      ),
    );
    return card().textContent;
  };
  expect(await words(false)).toContain("No calls yet");
  const over = await words(true);
  expect(over).toContain("No calls");
  expect(over).not.toContain("No calls yet");
});
