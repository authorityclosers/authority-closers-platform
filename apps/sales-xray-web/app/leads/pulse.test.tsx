import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../ui/alerts", () => ({ raiseAlert: vi.fn() }));

import { raiseAlert } from "../ui/alerts";
import { announceWorkspaceChange } from "../workspace-change";
import { DueSoonWatch } from "./due-soon";
import { LeadsTabIcon } from "./leads-badge";
import { forgetPulse, onPulse, type Pulse } from "./pulse";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The app's one light question a minute (23 Dec 2026): the badge and the
// due-soon banner come with its answer, and read for themselves, at their own
// pace, where there is none.
const MINUTE = 60 * 1000;
let root: Root;
let host: HTMLDivElement;
let asked: string[] = [];
let pulse: (mark: string | null) => Response | Promise<Response>;
let badge = { overdue: 0, to_call: 3 };

const answer = (mark: string, known: string | null, item: unknown = null) =>
  Response.json({
    schema: "lead-desk/1",
    mark,
    badge: known === mark ? null : badge,
    item,
    generated_at: "2026-12-23T06:00:00Z",
  });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-23T06:00:00Z") });
  localStorage.clear();
  vi.mocked(raiseAlert).mockClear();
  asked = [];
  badge = { overdue: 0, to_call: 3 };
  pulse = (known) => answer("one", known);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const at = new URL(url, "https://app.example.test");
    if (at.pathname === "/v1/lead-desk/pulse")
      return pulse(at.searchParams.get("mark"));
    if (at.pathname === "/v1/lead-desk/badge") return Response.json(badge);
    if (at.pathname === "/v1/lead-desk/soon")
      return Response.json({ item: null });
    return Response.json([]);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  announceWorkspaceChange("stayed");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const count = (path: string) =>
  asked.filter((url) => url.split("?")[0] === `/v1/lead-desk/${path}`).length;
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const shown = () => host.textContent;

async function mount() {
  await act(async () =>
    root.render(
      <>
        <LeadsTabIcon live />
        <DueSoonWatch live />
      </>,
    ),
  );
  await pass(0);
}

it("asks one light question a minute instead of the badge and due-soon reads", async () => {
  await mount();
  expect(shown()).toBe("3");
  expect([count("badge"), count("soon")]).toEqual([1, 1]);
  await pass(60 * MINUTE);
  expect(count("pulse")).toBe(60);
  // The first reads only: nothing else was asked for in an hour.
  expect([count("badge"), count("soon")]).toEqual([1, 1]);
});

it("shows a new count and what is due within the hour in the same minute", async () => {
  await mount();
  await pass(MINUTE);
  badge = { overdue: 1, to_call: 4 };
  pulse = (known) =>
    answer("two", known, {
      lead_id: "lead-1",
      lead_name: "Asha Sample",
      what: "follow_up",
      at: "2026-12-23T06:40:00Z",
      minutes: 38,
      title: null,
      words: "Asha Sample: follow-up in 38 min",
    });
  await pass(MINUTE);
  expect(shown()).toBe("4");
  expect(host.querySelector("[data-tone='bad']")).not.toBeNull();
  expect(vi.mocked(raiseAlert).mock.calls[0][0].title).toBe(
    "Asha Sample: follow-up in 38 min",
  );
  // Asked with the mark it had, so an unchanged minute answers without a badge.
  expect(asked.at(-1)).toBe("/v1/lead-desk/pulse?mark=one");
});

it("has the badge again in the fifth quiet minute: time alone changes it too", async () => {
  await mount();
  await pass(MINUTE);
  // A missed call from three days ago stops asking for a call back.
  badge = { overdue: 0, to_call: 2 };
  await pass(4 * MINUTE);
  expect(shown()).toBe("3");
  await pass(MINUTE);
  expect(shown()).toBe("2");
  expect(asked.slice(-2)).toEqual([
    "/v1/lead-desk/pulse?mark=one",
    "/v1/lead-desk/pulse",
  ]);
  // Then small answers again.
  await pass(MINUTE);
  expect(asked.at(-1)).toBe("/v1/lead-desk/pulse?mark=one");
  expect(count("badge")).toBe(1);
});

it("reads as before where the server doesn't know the question", async () => {
  pulse = () => Response.json({ detail: "Not Found" }, { status: 404 });
  await mount();
  badge = { overdue: 0, to_call: 5 };
  await pass(2 * MINUTE);
  expect(shown()).toBe("5");
  await pass(8 * MINUTE);
  // Every two minutes and every minute, as they always were...
  expect([count("badge"), count("soon")]).toEqual([6, 11]);
  // ...and the question itself is not asked again for a while.
  expect(count("pulse")).toBe(1);
  await pass(2 * MINUTE);
  expect(count("pulse")).toBe(2);
});

it("reads as before when the question gets no answer in time", async () => {
  await mount();
  pulse = () => new Promise<Response>(() => {});
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    asked.push(url);
    if (url.startsWith("/v1/lead-desk/soon"))
      return Promise.resolve(Response.json({ item: null }));
    if (url.startsWith("/v1/lead-desk/badge"))
      return Promise.resolve(Response.json(badge));
    return new Promise((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new Error("late"))),
    );
  });
  await pass(MINUTE + 11 * 1000);
  expect(count("soon")).toBe(2);
  await pass(MINUTE);
  expect(count("pulse")).toBe(2);
  expect(count("soon")).toBe(3);
});

it("tells everyone afresh after a read that didn't come", async () => {
  const heard: (Pulse | null)[] = [];
  const stop = onPulse((next) => heard.push(next));
  await pass(2 * MINUTE);
  expect(heard[0]?.mark).toBe(heard[1]?.mark);
  expect(heard[1]?.badge).toBeNull();
  forgetPulse();
  await pass(MINUTE);
  expect(heard[2]?.mark).not.toBe(heard[1]?.mark);
  expect(heard[2]?.badge).toEqual(badge);
  stop();
  await pass(3 * MINUTE);
  expect(heard).toHaveLength(3);
});
