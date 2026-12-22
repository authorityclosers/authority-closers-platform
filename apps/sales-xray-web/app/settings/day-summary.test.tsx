// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The team's day at 7 in the evening: a switch in the Settings list itself.
const said = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../notice-center", () => ({ notify: said.notify }));

import { DaySummaryRow } from "./day-summary";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const VIEW = {
  first_call: true,
  missed_call: false,
  no_follow_up: true,
  seller_idle: false,
  first_call_minutes: 15,
  first_call_by_target: false,
  work_hours: true,
  summary_days: [] as number[],
  phones: 1,
};

let host: HTMLUListElement;
let root: Root;
let view: typeof VIEW;
let refuses: boolean;
let saved: unknown[];

beforeEach(() => {
  host = document.createElement("ul");
  document.body.append(host);
  root = createRoot(host);
  view = { ...VIEW };
  refuses = false;
  saved = [];
  said.notify.mockReset();
  vi.stubGlobal("fetch", async (_: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PUT") {
      if (refuses) return new Response("{}", { status: 500 });
      const body = JSON.parse(String(init.body)) as { summary_days: number[] };
      saved.push(body);
      view = { ...view, ...body };
    }
    return Response.json(view);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const knob = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
const tap = async () => {
  await act(async () => knob().click());
  await settle();
};

it("turns the summary on with one tap and leaves the other alerts as they are", async () => {
  await act(async () => root.render(<DaySummaryRow />));
  await settle();
  expect(knob().getAttribute("aria-checked")).toBe("false");
  expect(host.textContent).toBe("Daily summary7 PM, on your phone");
  await tap();
  expect(saved).toEqual([
    {
      first_call: true,
      missed_call: false,
      no_follow_up: true,
      seller_idle: false,
      summary_days: [0, 1, 2, 3, 4, 5],
    },
  ]);
  expect(knob().getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toBe("Daily summary7 PM · Mon–Sat");
  expect(said.notify).not.toHaveBeenCalled();
  await tap();
  expect(saved.at(-1)).toMatchObject({ summary_days: [] });
  expect(knob().getAttribute("aria-checked")).toBe("false");
});

it("says where it comes when no phone has the app yet", async () => {
  view = { ...VIEW, phones: 0 };
  await act(async () => root.render(<DaySummaryRow />));
  await settle();
  await tap();
  expect(said.notify).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "info", title: "It comes to your phone" }),
  );
});

it("goes back where it was when the save fails, and says so", async () => {
  await act(async () => root.render(<DaySummaryRow />));
  await settle();
  refuses = true;
  await tap();
  expect(knob().getAttribute("aria-checked")).toBe("false");
  expect(said.notify).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "error" }),
  );
});
