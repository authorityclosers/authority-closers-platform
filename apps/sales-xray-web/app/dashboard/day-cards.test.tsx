import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setKeptStoreForTests } from "../shell/kept-data";
import { MyTargetsCard, TeamDayCard } from "./day-cards";
import { resetHomeReads } from "./home-load";

const id = (n: number) =>
  `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const side = (attempted: number, late: number) => ({
  attempted,
  connected: 0,
  late,
  missed_calls: 0,
  not_called_back: 0,
});

let late: number[];
let progress: unknown[];
let down: boolean;
let asked: string[];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  late = [0, 0];
  progress = [];
  down = false;
  asked = [];
  resetHomeReads();
  setKeptStoreForTests(null);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      const body = down
        ? null
        : url.includes("/performance/sellers")
          ? {
              days: 1,
              team: true,
              sellers: late.map((waiting, index) => ({
                person_id: id(index),
                name: `Seller ${index}`,
                inbound: side(9, waiting),
                cold: side(0, 0),
                last_call_at: new Date().toISOString(),
              })),
            }
          : url.endsWith("/targets/team")
            ? { sellers: [] }
            : url.endsWith("/targets")
              ? { person_id: id(0), targets: [], progress }
              : {
                  reps: late.map((_, index) => ({
                    person_id: id(index),
                    name: `Seller ${index}`,
                    available: true,
                    on_leave: false,
                  })),
                  settings: {},
                };
      return new Response(JSON.stringify(body ?? { detail: "Down." }), {
        status: body ? 200 : 500,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const draw = async (card: ReactNode) => {
  await act(async () => root.render(card));
  for (let turn = 0; turn < 10; turn += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

it("says how many sellers need help and opens Team today", async () => {
  late = [4, 0, 1];
  await draw(<TeamDayCard />);
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "/organisation/team",
  );
  expect(host.textContent).toContain("2 sellers need your help");
});

it("counts one seller as one, and claims nothing when nobody needs help", async () => {
  late = [4, 0];
  await draw(<TeamDayCard />);
  expect(host.textContent).toContain("1 seller needs your help");
  await act(async () => root.render(null));
  resetHomeReads();
  setKeptStoreForTests(null);
  late = [0, 0];
  await draw(<TeamDayCard />);
  expect(host.textContent).toContain("Each seller's day and targets");
  expect(host.textContent).not.toContain("0");
});

it("reads the team only after the day's calls, so the first screen comes first", async () => {
  const answers = globalThis.fetch;
  let calls: () => void = () => {};
  const waits = new Promise<void>((done) => (calls = done));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (String(input).includes("/performance/sellers")) {
      asked.push("calls asked");
      await waits;
    }
    return answers(input);
  });
  late = [4, 0];
  await draw(<TeamDayCard />);
  expect(asked).toEqual(["calls asked"]);
  expect(host.querySelector("a")).not.toBeNull();
  calls();
  await draw(<TeamDayCard />);
  expect(asked.some((url) => url.endsWith("/targets/team"))).toBe(true);
  expect(host.textContent).toContain("1 seller needs your help");
});

it("keeps the way in when the numbers don't load", async () => {
  down = true;
  await draw(<TeamDayCard />);
  expect(host.querySelector("a")).not.toBeNull();
  expect(host.textContent).toContain("Each seller's day and targets");
});

it("shows a seller their targets as progress", async () => {
  progress = [
    { metric: "calls", period: "day", target: 40, done: 12, behind: true },
    { metric: "meetings", period: "week", target: 3, done: 4, behind: false },
  ];
  await draw(<MyTargetsCard />);
  expect(asked).toEqual(["/v1/lead-desk/targets"]);
  const lines = [...host.querySelectorAll("li")];
  expect(lines.map((line) => line.textContent)).toEqual([
    "Calls today12 of 40",
    "Meetings this week4 of 3",
  ]);
  // Past the target the bar is full, never longer.
  expect(lines.map((line) => line.querySelector("i")?.style.transform)).toEqual(
    ["scaleX(0.3)", "scaleX(1)"],
  );
});

it("draws nothing for a seller with no targets", async () => {
  await draw(<MyTargetsCard />);
  expect(host.innerHTML).toBe("");
});

it("goes by the time it is now, as Team today does, not by when Home opened", async () => {
  // A Tuesday, 10:05 in India.
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: new Date("2026-12-22T04:35:00Z"),
  });
  try {
    await draw(<TeamDayCard />);
    expect(host.textContent).toContain("Each seller's day and targets");
    vi.setSystemTime(new Date("2026-12-22T08:35:00Z"));
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(host.textContent).toContain("2 sellers need your help");
  } finally {
    vi.useRealTimers();
  }
});
