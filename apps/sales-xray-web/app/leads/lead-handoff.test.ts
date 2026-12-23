// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

import { moveScreen } from "../shell/screen-transition";
import {
  HANDED_FOR_MS,
  LEAD_ADDED_EVENT,
  handOverCall,
  handOverLead,
  handOverRound,
  takeHandedLead,
  type HandedLead,
} from "./lead-handoff";

afterEach(() => {
  vi.useRealTimers();
  takeHandedLead();
});

// Phone personas ph2-33 (1 Nov 2026): Start cold calling handed a lead over to
// be called at once, so the dialer opened before the seller saw the card.
it("hands over a round to start at its card, apart from a call to place now", () => {
  const heard: HandedLead[] = [];
  const listen = vi.fn((event: Event) =>
    heard.push((event as CustomEvent<HandedLead>).detail),
  );
  window.addEventListener(LEAD_ADDED_EVENT, listen);
  handOverRound("lead-1");
  expect(heard.at(-1)).toEqual({ leadId: "lead-1", call: false, round: true });
  expect(takeHandedLead()).toEqual({
    leadId: "lead-1",
    call: false,
    round: true,
  });
  expect(takeHandedLead()).toBeNull();
  handOverLead("lead-2", true);
  expect(takeHandedLead()).toEqual({ leadId: "lead-2", call: true });
  window.removeEventListener(LEAD_ADDED_EVENT, listen);
});

it("lets go of a lead whose page never came, so nothing dials by itself later", () => {
  vi.useFakeTimers();
  handOverCall({ lead_id: "lead-1", revision: 3 });
  vi.advanceTimersByTime(HANDED_FOR_MS - 1);
  expect(takeHandedLead()).toMatchObject({ leadId: "lead-1", call: true });

  handOverCall({ lead_id: "lead-1", revision: 3 });
  vi.advanceTimersByTime(HANDED_FOR_MS);
  expect(takeHandedLead()).toBeNull();
});

it("lets go of it as soon as another page is asked for", () => {
  handOverCall({ lead_id: "lead-1", revision: 3 });
  // Its own way to Leads keeps it.
  moveScreen(() => undefined, "/chats", "/leads");
  expect(takeHandedLead()).toMatchObject({ leadId: "lead-1" });

  handOverCall({ lead_id: "lead-1", revision: 3 });
  moveScreen(() => undefined, "/chats", "/dashboard");
  moveScreen(() => undefined, "/dashboard", "/leads");
  expect(takeHandedLead()).toBeNull();
});
