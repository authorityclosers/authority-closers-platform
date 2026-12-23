// The leads nearest a sale come first on a seller's Home: the company's own
// Interested stage and the one after its demo, by their own names.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { HomeSide } from "./my-day-client";
import { TodayCards } from "./seller-home";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const own = (extra: Partial<HomeSide>): HomeSide => {
  const numbers = {
    calls: 0,
    connected: 0,
    talk_seconds: 0,
    follow_ups_done: 0,
    new_assigned: 0,
  } as HomeSide["numbers"];
  return {
    counts: {
      new: 8,
      open_leads: 22,
      follow_ups_today: 7,
      interested: 12,
      meetings_held: 3,
    },
    numbers,
    numbers_week: numbers,
    numbers_month: numbers,
    to_call_today: { left: 0, called: 0 },
    next_lead: null,
    upcoming: [],
    new_key: "new",
    open_key: "open_leads",
    ...extra,
  };
};
const draw = (side: HomeSide | null, failed = false) =>
  act(async () =>
    root.render(
      <TodayCards side="inbound" own={side} tasks={2} failed={failed} />,
    ),
  );
const cards = () =>
  Array.from(host.querySelectorAll<HTMLElement>("[data-card]"));
const names = () => cards().map((card) => card.dataset.card);

it("puts Interested and the demo stage first, each opening the list it counts", async () => {
  await draw(
    own({
      interested_key: "warm",
      interested_label: "Warm lead",
      held_key: "visited",
      held_label: "Visit done",
    }),
  );
  expect(names()).toEqual([
    "interested",
    "held",
    "new",
    "open",
    "follow_ups",
    "tasks",
  ]);
  const [warm, visited] = cards();
  expect(warm.textContent).toContain("Warm lead");
  expect(warm.getAttribute("href")).toContain("step=warm");
  expect(warm.getAttribute("href")).toContain("view=all");
  expect(visited.textContent).toContain("Visit done");
  expect(visited.getAttribute("href")).toContain("step=visited");
});

it("leaves out a stage the company has not, and both when nothing loaded", async () => {
  await draw(own({ interested_key: "warm", interested_label: "Warm lead" }));
  expect(names()).toEqual(["interested", "new", "open", "follow_ups", "tasks"]);
  await draw(own({}));
  expect(names()).toEqual(["new", "open", "follow_ups", "tasks"]);
  await draw(null, true);
  expect(names()).toEqual(["new", "open", "follow_ups", "tasks"]);
});

it("holds their places without a name while the day is read", async () => {
  await draw(null);
  expect(names().slice(0, 2)).toEqual(["interested", "held"]);
  expect(cards()[0].textContent?.trim()).toBe("");
});
